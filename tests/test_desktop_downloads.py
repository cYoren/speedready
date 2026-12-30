"""Desktop gloss packs and Piper voices: damaged files and incomplete downloads are rejected before
they replace a good file, downloads use unique temp names, and two copies do not disturb each other.
Run: python3 tests/test_desktop_downloads.py"""
import json,sqlite3,sys,tempfile,time,types,unittest,urllib.error
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import speedready as app

def make_pack(path,src='de',tgt='pt',built='2026-12-29'):
    db=sqlite3.connect(path)
    db.executescript('CREATE TABLE meta(key TEXT PRIMARY KEY,value TEXT);CREATE TABLE forms(form TEXT PRIMARY KEY,lemma TEXT);'
                     'CREATE TABLE gloss(word TEXT,pos TEXT,tgt TEXT,prio INT);CREATE TABLE freq(word TEXT PRIMARY KEY,rank INT);')
    db.executemany('INSERT INTO meta VALUES(?,?)',[('src',src),('tgt',tgt),('built',built)])
    db.commit();db.close();return Path(path).read_bytes()

class Resp:
    def __init__(s,body=b'',headers=None,status=200,chunks=None,delay=0):
        s.body=body;s.headers=headers or {};s.status=status;s.chunks=chunks;s.delay=delay
    def __enter__(s):return s
    def __exit__(s,*a):return False
    def read(s,n=-1):
        if s.chunks is not None:
            if s.delay:time.sleep(s.delay)
            return s.chunks.pop(0) if s.chunks else b''
        if not s.body:return b''
        out,s.body=s.body[:n],s.body[n:]
        return out
class PackValidationTests(unittest.TestCase):
    def test_good_and_damaged_packs(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d)/'gloss-de-pt.sqlite';good=make_pack(p)
            self.assertTrue(app.validate_pack(p,'de','pt'))
            self.assertFalse(app.validate_pack(p,'de','es'))
            bad=Path(d)/'bad.sqlite';bad.write_bytes(b'<html>error</html>')
            self.assertFalse(app.validate_pack(bad))
            trunc=Path(d)/'trunc.sqlite';trunc.write_bytes(good[:len(good)//2]+b'x'*50)
            self.assertFalse(app.validate_pack(trunc))
            nobuilt=Path(d)/'nobuilt.sqlite';make_pack(nobuilt,built='')
            self.assertFalse(app.validate_pack(nobuilt))

class FakeWeb:
    def __init__(self,routes):self.routes=routes;self.calls=[]
    def __call__(self,req,timeout=None):
        url=req.full_url if hasattr(req,'full_url') else str(req);self.calls.append(url)
        route=self.routes.get(url)
        if route is None:raise urllib.error.HTTPError(url,404,'Not Found',{},None)
        if isinstance(route,Exception):raise route
        return route() if callable(route) else route

class GlossDownloadTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.dir=Path(self.tmp.name);self.pack=self.dir/'gloss-de-pt.sqlite'
        self.old_packs=app.PACKS;self.old_url=app.PACK_URL;self.old_open=app.urllib.request.urlopen
        app.PACKS=self.dir;app.PACK_URL='https://packs.example/gloss-{src}-{tgt}.sqlite'
        self.addCleanup(self.restore)
    def restore(self):app.PACKS=self.old_packs;app.PACK_URL=self.old_url;app.urllib.request.urlopen=self.old_open
    def wait(self,fn,timeout=3):
        end=time.time()+timeout
        while time.time()<end:
            if fn():return True
            time.sleep(0.01)
        return False
    def test_fetch_validates_temp_before_rename_and_checks_published_hash(self):
        good=make_pack(self.pack.parent/'good.sqlite')
        import hashlib
        digest=hashlib.sha256(good).hexdigest()
        web=FakeWeb({'https://packs.example/gloss-de-pt.sqlite.sha256':Resp(f'{digest}  gloss-de-pt.sqlite\n'.encode()),
                     'https://packs.example/gloss-de-pt.sqlite':Resp(good)})
        app.urllib.request.urlopen=web
        g=app.Gloss('de','pt',lambda *_:None,lambda:False,path=self.pack)
        self.assertTrue(self.wait(lambda:g.db is not None or g.error),g.error)
        self.assertIsNotNone(g.db);self.assertTrue(app.validate_pack(self.pack,'de','pt'))
        self.assertFalse(list(self.dir.glob('*.part')))
        self.assertTrue(any(u.endswith('gloss-de-pt.sqlite.sha256') for u in web.calls))
    def test_bad_hash_or_html_or_truncated_never_becomes_pack(self):
        good=make_pack(self.dir/'good.sqlite')
        for label,routes in {
            'hash':{'https://packs.example/gloss-de-pt.sqlite.sha256':Resp(b'0'*64+b'  x\n'),'https://packs.example/gloss-de-pt.sqlite':Resp(good)},
            'html':{'https://packs.example/gloss-de-pt.sqlite.sha256':Resp(body=b'',status=404) if False else urllib.error.HTTPError('u',404,'Not Found',{},None),
                    'https://packs.example/gloss-de-pt.sqlite':Resp(b'<!doctype html><html>error</html>'*50)},
            'truncated':{'https://packs.example/gloss-de-pt.sqlite.sha256':urllib.error.HTTPError('u',404,'Not Found',{},None),
                         'https://packs.example/gloss-de-pt.sqlite':Resp(headers={'Content-Length':str(len(good)+10)},chunks=[good[:20],good[20:]])},
        }.items():
            with self.subTest(label):
                if self.pack.exists():self.pack.unlink()
                app.urllib.request.urlopen=FakeWeb(routes)
                g=app.Gloss('de','pt',lambda *_:None,lambda:False,path=self.pack)
                self.assertTrue(self.wait(lambda:g.error is not None or g.db is not None))
                self.assertIsNone(g.db,label);self.assertIsNotNone(g.error)
                self.assertFalse(self.pack.exists(),label)
                self.assertFalse(list(self.dir.glob('*.part')),label)
    def test_existing_damaged_pack_is_detected_and_reloaded(self):
        self.pack.write_bytes(b'<html>not sqlite</html>')
        good=make_pack(self.dir/'good.sqlite')
        web=FakeWeb({'https://packs.example/gloss-de-pt.sqlite.sha256':urllib.error.HTTPError('u',404,'Not Found',{},None),
                     'https://packs.example/gloss-de-pt.sqlite':Resp(good)})
        app.urllib.request.urlopen=web
        g=app.Gloss('de','pt',lambda *_:None,lambda:False,path=self.pack)
        self.assertTrue(self.wait(lambda:g.db is not None or g.error),g.error)
        self.assertIsNotNone(g.db);self.assertTrue(app.validate_pack(self.pack,'de','pt'))
        self.assertTrue((self.dir/'gloss-de-pt.sqlite.damaged').exists())
    def test_two_copies_same_pair_use_unique_temp_files_and_both_finish(self):
        good=make_pack(self.dir/'good.sqlite','de','pt')
        def slow_ok():
            chunks=[good[i:i+16] for i in range(0,len(good),16)]
            return Resp(chunks=chunks,delay=0.001,headers={'Content-Length':str(len(good))})
        dests=[];real=app.stream_download
        def record(url,dest,*a,**kw):dests.append(dest);return real(url,dest,*a,**kw)
        app.stream_download=record;self.addCleanup(lambda:setattr(app,'stream_download',real))
        web=FakeWeb({'https://packs.example/gloss-de-pt.sqlite.sha256':urllib.error.HTTPError('u',404,'Not Found',{},None),
                     'https://packs.example/gloss-de-pt.sqlite':slow_ok})
        app.urllib.request.urlopen=web
        a=app.Gloss('de','pt',lambda *_:None,lambda:False,path=self.pack)
        b=app.Gloss('de','pt',lambda *_:None,lambda:False,path=self.pack)
        self.assertTrue(self.wait(lambda:(a.db or a.error) and (b.db or b.error)))
        self.assertIsNotNone(a.db);self.assertIsNotNone(b.db)
        self.assertTrue(app.validate_pack(self.pack,'de','pt'))
        self.assertGreaterEqual(len(dests),2);self.assertEqual(len(set(dests)),len(dests),'each copy downloads to its own temp file')
        self.assertFalse(list(self.dir.glob('*.part')))
        self.assertFalse(list(self.dir.glob('.*.part')))

class VoiceTests(unittest.TestCase):
    def test_voice_validation_and_damaged_existing_file_redownloaded(self):
        with tempfile.TemporaryDirectory() as d:
            old_voices=app.VOICES;app.VOICES=Path(d);self.addCleanup(lambda:setattr(app,'VOICES',old_voices))
            old_open=app.urllib.request.urlopen
            try:
                name='de_DE-thorsten-medium'
                (Path(d)/(name+'.onnx')).write_bytes(b'<html>error page</html>'*100)
                (Path(d)/(name+'.onnx.json')).write_text('{broken')
                good_model=b'\x08\x07"'+b'x'*4000
                good_json=json.dumps({'audio':{'sample_rate':22050}}).encode()
                web=FakeWeb({f'https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/medium/{name}.onnx':lambda:Resp(good_model,headers={'Content-Length':str(len(good_model))}),
                             f'https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/medium/{name}.onnx.json':lambda:Resp(good_json,headers={'Content-Length':str(len(good_json))})})
                app.urllib.request.urlopen=web
                loads=[]
                fake_piper=types.ModuleType('piper')
                class PiperVoice:
                    @staticmethod
                    def load(path):loads.append(path);return object()
                fake_piper.PiperVoice=PiperVoice
                old_mod=sys.modules.get('piper');sys.modules['piper']=fake_piper
                self.addCleanup(lambda:sys.modules.__setitem__('piper',old_mod) if old_mod else sys.modules.pop('piper',None))
                tts=app.TTS();statuses=[]
                v=tts.voice(name,statuses.append)
                self.assertIsNotNone(v);self.assertTrue(loads)
                self.assertTrue(app.validate_voice_file(Path(d)/(name+'.onnx'),'.onnx'))
                self.assertTrue(app.validate_voice_file(Path(d)/(name+'.onnx.json'),'.json'))
                self.assertFalse(list(Path(d).glob('*.part')))
            finally:app.urllib.request.urlopen=old_open
    def test_model_that_fails_to_load_is_redownloaded_once(self):
        with tempfile.TemporaryDirectory() as d:
            old_voices=app.VOICES;app.VOICES=Path(d);self.addCleanup(lambda:setattr(app,'VOICES',old_voices))
            old_open=app.urllib.request.urlopen
            try:
                name='de_DE-thorsten-medium'
                (Path(d)/(name+'.onnx')).write_bytes(b'\x08\x07'+b'x'*4000)
                (Path(d)/(name+'.onnx.json')).write_text('{"audio":{}}')
                good_model=b'\x08\x07"'+b'y'*4000;good_json=b'{"audio":{"sample_rate":22050}}'
                web=FakeWeb({f'https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/medium/{name}.onnx':lambda:Resp(good_model),
                             f'https://huggingface.co/rhasspy/piper-voices/resolve/main/de/de_DE/thorsten/medium/{name}.onnx.json':lambda:Resp(good_json)})
                app.urllib.request.urlopen=web
                calls=[]
                fake_piper=types.ModuleType('piper')
                class PiperVoice:
                    @staticmethod
                    def load(path):
                        calls.append(Path(path).read_bytes())
                        if len(calls)==1:raise RuntimeError('corrupt model')
                        return object()
                fake_piper.PiperVoice=PiperVoice
                old_mod=sys.modules.get('piper');sys.modules['piper']=fake_piper
                self.addCleanup(lambda:sys.modules.__setitem__('piper',old_mod) if old_mod else sys.modules.pop('piper',None))
                tts=app.TTS();tts.voice(name,lambda *_:None)
                self.assertEqual(len(calls),2)
                self.assertEqual((Path(d)/(name+'.onnx')).read_bytes()[:3],b'\x08\x07"')
                self.assertFalse(list(Path(d).glob('*.part')))
            finally:app.urllib.request.urlopen=old_open

if __name__=='__main__':unittest.main()
