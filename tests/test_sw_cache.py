"""The service worker cache name must follow the content of web/; a forgotten bump fails the suite."""
import shutil,subprocess,sys,unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent

class SwCacheTests(unittest.TestCase):
    def test_cache_name_matches_web_content(self):
        r=subprocess.run([sys.executable,str(ROOT/'tools'/'stamp_sw.py'),'--check'],capture_output=True,text=True)
        self.assertEqual(r.returncode,0,r.stderr or r.stdout)
    def test_precache_waits_for_all_files_and_never_skips_waiting(self):
        sw=(ROOT/'web'/'sw.js').read_text()
        self.assertNotIn('self.skipWaiting',sw,'an update must not activate over open pages and mix old and new files')
        self.assertIn('addAll(ASSETS)',sw)
        self.assertIn('caches.delete(CACHE)',sw)

if __name__=='__main__':unittest.main()
