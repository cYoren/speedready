"""Screen wake lock controller: acquire/release timing, visibility, idle timeout and native bridges."""
import shutil,subprocess,unittest
from pathlib import Path

ROOT=Path(__file__).resolve().parent.parent
NODE=shutil.which('node')

@unittest.skipUnless(NODE,'node not installed')
class WakeLockTests(unittest.TestCase):
    def test_controller_and_bridges(self):
        r=subprocess.run([NODE,str(ROOT/'tests'/'wakelock.cjs')],check=True,capture_output=True,text=True)
        self.assertIn('Wake lock controller checks passed',r.stdout)

if __name__=='__main__':unittest.main()
