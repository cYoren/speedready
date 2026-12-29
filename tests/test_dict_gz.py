"""The bundled dictionary ships gzipped and loads through the reader's decompression path."""
import shutil,subprocess,unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
NODE=shutil.which('node')

@unittest.skipUnless(NODE,'node not installed')
class DictGzTests(unittest.TestCase):
    def test_gzipped_dictionary_loads_and_falls_back_to_plain_json(self):
        r=subprocess.run([NODE,str(ROOT/'tests'/'dict_gz.cjs')],check=True,capture_output=True,text=True)
        self.assertIn('Compressed dictionary load checks passed',r.stdout)

if __name__=='__main__':unittest.main()
