#!/usr/bin/env python3
"""The desktop sender: nothing goes out when the key is empty or the switch is off, turning it off
deletes the anonymous id and sends no event, turning it on makes a new id, corrupt state is backed
up and writes are atomic. Run: python3 tests/test_posthog.py"""
import json,sys,tempfile,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
import posthog

class Fake:
    def __init__(s):s.sent=[]
    def __call__(s,body):s.sent.append(body)

class Analytics(unittest.TestCase):
    def make(s,key=posthog.KEY,enabled=True,send=None,path=None):
        tmp=tempfile.TemporaryDirectory();s.addCleanup(tmp.cleanup)
        path=path or (Path(tmp.name)/'analytics.json')
        flag=enabled
        return posthog.Analytics(path,'1.0.10',locale='pt',is_enabled=(flag if callable(flag) else (lambda:flag)),
                                 key=key,send=send if send is not None else Fake())
    def batch(s,a):
        import time
        for _ in range(40):                     # the POST runs on a daemon thread: let it land
            if a.send.sent:break
            time.sleep(0.01)
        return a.send.sent
    def test_empty_key_sends_nothing(s):
        a=s.make(key='');a.track('app_opened');a.opt_out()
        s.assertEqual(s.batch(a),[])
        s.assertFalse(a.path.exists())
    def test_switch_off_sends_nothing_and_keeps_no_id(s):
        a=s.make(enabled=False);a.track('reading_session_completed',wpm_bucket='250_399',minutes_bucket='5_14')
        s.assertEqual(s.batch(a),[])
        s.assertFalse(a.path.exists(),'no anonymous id file while off')
        s.assertNotIn('distinct_id',a.state)
    def test_turning_off_sends_no_event_and_deletes_id(s):
        a=s.make();a.track('app_opened')
        s.assertEqual(s.batch(a)[0]['batch'][0]['event'],'app_opened')
        old=a.state['distinct_id'];s.assertTrue(a.path.exists())
        a.opt_out()
        s.assertEqual(len(a.send.sent),1,'opt-out sends no event')
        s.assertFalse(a.path.exists(),'anonymous id deleted on opt-out')
        s.assertNotIn('distinct_id',a.state)
        # switch on again: a new id
        a.track('app_opened')
        events=[e for body in s.batch(a)[1:] for e in body['batch']]
        s.assertEqual(len(events),1)
        s.assertNotEqual(events[0]['distinct_id'],old,'on again means a new id')
        s.assertEqual(json.loads(a.path.read_text())['distinct_id'],events[0]['distinct_id'])
    def test_queued_batch_sends_nothing_after_opt_out(s):
        flag=[True];a=s.make(enabled=lambda:flag[0]);flag[0]=False;a.opt_out();a._flush([{'event':'reading_session_completed','distinct_id':'old'}])
        s.assertEqual(a.send.sent,[],'off sends nothing even for already queued batches')
    def test_toggle_without_opt_out_drops_id_and_mints_new(s):
        flag=[True]
        a=s.make(enabled=lambda:flag[0]);a.track('app_opened');old=a.state['distinct_id']
        flag[0]=False;a.track('reading_session_completed',wpm_bucket='250_399',minutes_bucket='5_14')
        s.assertFalse(a.path.exists());s.assertNotIn('distinct_id',a.state)
        flag[0]=True;a.track('app_opened')
        events=[e for body in s.batch(a) for e in body['batch']]
        s.assertEqual([e['event'] for e in events],['app_opened','app_opened'])
        s.assertNotEqual(a.state['distinct_id'],old)
    def test_corrupt_state_is_backed_up_not_silently_replaced(s):
        tmp=tempfile.TemporaryDirectory();s.addCleanup(tmp.cleanup)
        path=Path(tmp.name)/'analytics.json';path.write_text('{broken')
        a=s.make(path=path);a.track('app_opened')
        s.assertEqual((Path(tmp.name)/'analytics.json.bak').read_text(),'{broken')
        s.assertTrue(a.state.get('distinct_id'))
        s.assertFalse(any(p.suffix=='.tmp' for p in Path(tmp.name).iterdir()),'atomic write leaves no temp file')
    def test_invalid_utf8_state_is_backed_up_as_bytes(s):
        tmp=tempfile.TemporaryDirectory();s.addCleanup(tmp.cleanup)
        path=Path(tmp.name)/'analytics.json';path.write_bytes(b'\xff\xfe{not utf8')
        a=s.make(path=path);a.track('app_opened')
        s.assertEqual((Path(tmp.name)/'analytics.json.bak').read_bytes(),b'\xff\xfe{not utf8')
        s.assertTrue(a.state.get('distinct_id'))
    def test_corrupt_state_while_off_keeps_backup_and_no_id(s):
        tmp=tempfile.TemporaryDirectory();s.addCleanup(tmp.cleanup)
        path=Path(tmp.name)/'analytics.json';path.write_text('not json')
        a=s.make(path=path,enabled=False)
        s.assertEqual((Path(tmp.name)/'analytics.json.bak').read_text(),'not json')
        s.assertFalse(path.exists());s.assertFalse(any(p.suffix=='.tmp' for p in Path(tmp.name).iterdir()))
    def test_payload_is_anonymous(s):
        a=s.make();a.track('reading_session_completed',wpm_bucket='250_399',minutes_bucket='5_14',
                           title='Der Prozess',text='hello',note='x')
        body=s.batch(a)[0];event=body['batch'][0];props=event['properties']
        s.assertEqual(body['api_key'],posthog.KEY)
        s.assertEqual(event['event'],'reading_session_completed')
        for key in('app','platform','app_version','locale','$process_person_profile'):
            s.assertIn(key,props)
        s.assertEqual(props['app'],'speedready')
        s.assertEqual(props['locale'],'pt')
        s.assertNotIn('title',props);s.assertNotIn('text',props);s.assertNotIn('note',props)
        s.assertEqual(props['wpm_bucket'],'250_399')
    def test_default_sender_is_usable(s):
        a=s.make(send=None)
        a.send=lambda body:None            # the instance's own sender is _post; the timeout it needs must exist
        s.assertEqual(a.timeout,5)         # _post() reads s.timeout: a local variable made every desktop event vanish
    def test_identity_is_persisted_before_the_first_event(s):
        a=s.make()
        s.assertEqual(json.loads(a.path.read_text())['distinct_id'],a.state['distinct_id'])
        b=posthog.Analytics(a.path,'1.0.10',is_enabled=lambda:True,send=Fake())   # a relaunch keeps the same reader
        s.assertEqual(b.state['distinct_id'],a.state['distinct_id'])
        c=posthog.Analytics(a.path,'1.0.10',is_enabled=lambda:True,key='',send=Fake())   # disabled build deletes the id
        s.assertFalse(a.path.exists());s.assertNotIn('distinct_id',c.state)
    def test_close_waits_for_a_slow_event(s):
        seen=[]
        def slow(body):
            import time;time.sleep(0.15);seen.append(body['batch'][0]['event'])
        a=s.make(send=slow)
        a.track('reading_session_completed',wpm_bucket='250_399',minutes_bucket='5_14')
        a.close()                                   # a closing window must not lose it
        s.assertEqual(seen,['reading_session_completed'])
    def test_switched_off_in_the_middle_of_an_event(s):
        on=[True];a=s.make(enabled=lambda:on[0]);real=a._ensure_state
        def off_first():on[0]=False;real()          # the reader switches off between two steps of the other thread
        a._ensure_state=off_first
        a.track('pack_downloaded',pack='de-pt');a.first_value(wpm_bucket='150_249');a.close()
        s.assertEqual(a.send.sent,[])
        s.assertFalse(a.path.exists());s.assertNotIn('distinct_id',a.state)
    def test_opt_out_deletes_the_id_in_the_copy_of_a_damaged_file(s):
        tmp=tempfile.TemporaryDirectory();s.addCleanup(tmp.cleanup);path=Path(tmp.name)/'analytics.json'
        path.write_text('{"distinct_id":"old-anon-123", "broken');a=s.make(path=path);a.opt_out()
        s.assertEqual(list(Path(tmp.name).iterdir()),[])
    def test_finished_events_are_not_kept(s):
        a=s.make()
        for _ in range(5):a.track('app_opened');[t.join() for t in a.pending]
        s.assertLessEqual(len(a.pending),1)
    def test_close_with_nothing_pending(s):
        a=s.make()
        s.assertIsNone(a.close())                    # an idle window closes without waiting or raising
    def test_first_value_only_once(s):
        a=s.make();a.first_value(wpm_bucket='150_249');a.first_value(wpm_bucket='150_249')
        events=[e['event'] for body in s.batch(a) for e in body['batch']]
        s.assertEqual(events,['first_value'])
        s.assertEqual(json.loads(a.path.read_text())['first_value'],True)

if __name__=='__main__':unittest.main()
