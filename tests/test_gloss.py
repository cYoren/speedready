"""The shipped web dictionary must carry the desktop reader's answers, surface forms included (TODO 7)."""
import gzip,json,sys,unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
sys.path.insert(0,str(ROOT/'tools'))
from export_web import web_lookup

D=json.loads(gzip.decompress((ROOT/'web/dict-de-pt.json.gz').read_bytes()))

class WebDictionaryTests(unittest.TestCase):
    def test_surface_forms_carry_their_own_scored_answer(self):
        self.assertIn('s',D)
        self.assertEqual(web_lookup(D,'Forscher')[0],'explorador')   # the noun, not a form of 'forschen'
        self.assertEqual(web_lookup(D,'Daten')[0],'dados')           # Datum, not the verb 'daten'
        self.assertEqual(web_lookup(D,'Dicht')[0],'grosso, crasso')  # the adjective the desktop picks
    def test_curated_glosses_still_win(self):
        self.assertEqual(web_lookup(D,'Buch'),('livro','Buch'))
        self.assertEqual(web_lookup(D,'ist'),('é; está','sein'))
        self.assertEqual(web_lookup(D,'wollen'),('querer','wollen'))
    def test_punctuation_is_stripped_the_way_the_reader_does(self):
        self.assertEqual(web_lookup(D,'»Haus«')[0],'casa')
        self.assertIsNone(web_lookup(D,'')[0])
    def test_bundled_dictionary_ships_gzipped_and_reads_back(self):
        from export_web import read_dict
        web=ROOT/'web'
        bundle=json.loads((web/'bundle.json').read_text())
        self.assertEqual(bundle['dict'],'dict-de-pt.json.gz')
        self.assertTrue((web/'dict-de-pt.json.gz').exists())
        self.assertFalse((web/'dict-de-pt.json').exists())
        self.assertEqual((web/'dict-de-pt.json.gz').read_bytes()[:2],b'\x1f\x8b')
        self.assertEqual(read_dict(web/'dict-de-pt.json.gz'),D)

if __name__=='__main__':unittest.main()
