#!/usr/bin/env python3
"""Speedready usage analytics, sent to PostHog (PostHog, Inc., USA) as plain HTTP batches.

What leaves the device: event names plus small numbers and enums (reading speed, session length in
minutes, interface language, app version). It never carries a book title, a file name, read text, a
looked-up word, a URL or anything typed: `track` drops any property whose name looks free-form.

Three off switches:
  1. reset the project API key in PostHog: every installed build is rejected, no release needed;
  2. set KEY to '' below and ship;
  3. delete this file and its call sites.
The Settings switch ("Share anonymous usage data") is on by default. Turning it off sends nothing
at all, not even a last event, and deletes the anonymous id. Turning it on again creates a new id.
No id is made while it is off. The web reader, Android and iOS share web/posthog.js instead; this
file is the desktop reader's sender.
"""
import datetime,json,os,re,threading,time,urllib.request,uuid

KEY='phc_xiF5C5q2NPD6oMh5A2VdUWT7UULDUW8SCGTKZVM7i7mm'
HOST='https://us.i.posthog.com/batch/'
UA={'Content-Type':'application/json','User-Agent':'Speedready/1.0 (https://github.com/cYoren/speedready)'}
BLOCKED=re.compile(r'(email|name|token|password|secret|message|text|query|prompt|content|transcript|note|title|file|path|url|book|sentence)',re.I)

def _write_atomic(path,text):
    """Write to a unique temporary name in the same folder, then rename it into place."""
    path.parent.mkdir(parents=True,exist_ok=True)
    tmp=path.with_name(path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        with open(tmp,'wb' if isinstance(text,(bytes,bytearray)) else 'w') as f:
            f.write(text);f.flush();os.fsync(f.fileno())
        os.replace(tmp,path)
        fd=None
        try:fd=os.open(path.parent,os.O_RDONLY|os.O_DIRECTORY);os.fsync(fd)
        except OSError:pass
        finally:
            if fd is not None:os.close(fd)
    except Exception:
        try:tmp.unlink()
        except OSError:pass
        raise

class Analytics:
    """Anonymous events only. A call returns at once: the POST happens on a daemon thread and a
    failure is dropped, because losing an event must never interrupt reading."""
    def __init__(s,state_path,version,platform='linux',locale='en',is_enabled=None,key=None,host=None,send=None,timeout=5):
        s.path,s.version,s.platform,s.locale,s.timeout=state_path,version,platform,locale,timeout
        s.key=KEY if key is None else key   # a test passes '' to prove the off switch
        s.host=host or HOST
        s.enabled=is_enabled or (lambda:True)
        s.send=send or s._post
        s.state={'first_value':False}
        if s.path.exists():
            raw=None
            try:
                raw=s.path.read_bytes()
                data=json.loads(raw.decode('utf-8'))
                if not isinstance(data,dict):raise ValueError('not an object')
                if isinstance(data.get('distinct_id'),str) and data['distinct_id']:s.state['distinct_id']=data['distinct_id']
                s.state['first_value']=bool(data.get('first_value',False))
            except Exception:
                # Keep the unreadable file (bytes included) as a backup before starting clean; never silently replace it.
                try:
                    if raw is not None:
                        bak=s.path.with_name(s.path.name+'.bak')
                        if not bak.exists():_write_atomic(bak,raw)
                except Exception:pass
                s.state={'first_value':False}
        s.lock=threading.RLock();s.pending=[]   # the lock keeps the id whole while another thread switches analytics off
        if s.on:
            if not s.state.get('distinct_id'):s.state['distinct_id']=str(uuid.uuid4())
            s.save()   # the anonymous id must survive the first launch, long before any reading milestone
        else:
            s._drop_identity()
    @property
    def on(s):return bool(s.key) and bool(s.enabled())
    def save(s):
        if not s.on or not s.state.get('distinct_id'):return
        try:_write_atomic(s.path,json.dumps(s.state))
        except Exception:pass
    def _drop_identity(s):
        s.state.pop('distinct_id',None);s.state['first_value']=False
        try:s.path.unlink(missing_ok=True)
        except OSError:pass
    def _ensure_state(s):
        if s.on and not s.state.get('distinct_id'):
            s.state['distinct_id']=str(uuid.uuid4());s.save()
        elif not s.on and ('distinct_id' in s.state or s.path.exists()):
            s._drop_identity()
    def event(s,name,props=None):
        s._ensure_state()
        now=datetime.datetime.now(datetime.timezone.utc).isoformat()
        clean={k:v for k,v in (props or {}).items()
               if not BLOCKED.search(k) and isinstance(v,(str,int,float,bool))}
        locale=s.locale() if callable(s.locale) else s.locale   # the interface language can change while it runs
        clean.update(app='speedready',platform=s.platform,app_version=s.version,locale=locale,
                     **{'$process_person_profile':False})
        return {'event':name,'distinct_id':s.state['distinct_id'],'timestamp':now,'uuid':str(uuid.uuid4()),'properties':clean}
    def track(s,name,**props):
        with s.lock:
            s._ensure_state()
            if s.state.get('distinct_id'):s._queue([s.event(name,props)])   # no id: analytics is off
    def opt_out(s):
        """Off sends nothing at all and deletes the anonymous id; on again starts a new one."""
        with s.lock:
            s._drop_identity()
            try:s.path.with_name(s.path.name+'.bak').unlink(missing_ok=True)   # the copy of a damaged file can hold the id too
            except OSError:pass
    def first_value(s,**props):
        """Once per device, the first time the reader finishes a real reading session."""
        with s.lock:
            s._ensure_state()
            if not s.state.get('distinct_id') or s.state.get('first_value'):return
            s.state['first_value']=True;s.save()
            s.track('first_value',**props)
    def _queue(s,batch):
        """One daemon thread per event: reading never waits for PostHog. close() gives the last ones time."""
        t=threading.Thread(target=s._flush,args=(batch,),daemon=True)
        s.pending=[x for x in s.pending if x.is_alive()]+[t];t.start()
    def close(s,timeout=2.0):
        """Finalize before the process exits: a closing window's session event must not die with its daemon thread."""
        end=time.monotonic()+timeout
        for t in s.pending:
            left=end-time.monotonic()
            if left<=0:break
            t.is_alive() and t.join(left)
        s.pending=[t for t in s.pending if t.is_alive()]
    def _flush(s,batch):
        if not s.on:return          # switched off while this event was queued: send nothing at all
        try:s.send({'api_key':s.key,'batch':batch})
        except Exception:pass
    def _post(s,body):
        req=urllib.request.Request(s.host,data=json.dumps(body).encode(),headers=UA)
        with urllib.request.urlopen(req,timeout=s.timeout) as r:r.read(200)

_instance=None
def configure(*args,**kwargs):
    global _instance
    _instance=Analytics(*args,**kwargs);return _instance
def track(name,**props):
    if _instance:_instance.track(name,**props)
def opt_out():
    if _instance:_instance.opt_out()
def first_value(**props):
    if _instance:_instance.first_value(**props)
def close(timeout=2.0):
    if _instance:_instance.close(timeout)
