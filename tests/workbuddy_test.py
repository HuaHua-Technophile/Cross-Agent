import hashlib
import importlib.util
import json
from pathlib import Path
import sqlite3
import unittest
import uuid
from unittest.mock import patch
import tempfile

spec=importlib.util.spec_from_file_location('wb',Path(__file__).resolve().parents[1]/'packages'/'workbuddy'/'workbuddy-desktop.py')
wb=importlib.util.module_from_spec(spec)
spec.loader.exec_module(wb)

class HandoffTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(dir=wb.os.environ['TEMP'])
        self.addCleanup(tmp.cleanup)
        self.log=Path(tmp.name)/'fixture.jsonl'
        self.sid=str(uuid.uuid4())
        self.events=[]
        self.add_turn('a'*32)

    def add_turn(self,rid):
        base=dict(type='message',sessionId=self.sid,cwd=str(wb.ROOT))
        self.events.extend([
            dict(base,role='user',providerData=dict(conversationRequestId=rid),
                 content=[dict(type='input_text',text='<user_query>test</user_query>')]),
            dict(type='reasoning',content='private'),
            dict(base,role='assistant',status='completed',providerData=dict(conversationRequestId=rid,model='sample-model'),
                 content=[dict(type='output_text',text='reply '+rid[0])]),
            dict(type='acp-terminal-state',cwd=str(wb.ROOT),requestId=rid,rootRequestId=rid,stopReason='end_turn',
                 providerData=dict(acpTerminalState=True,finishReason='stop'))])

    def read(self,after=None,answer=False,progress=False):
        self.log.write_text(''.join(json.dumps(e)+'\n' for e in self.events),encoding='utf8')
        return wb.desktop_turn(self.log,self.sid,'sample-model',after,answer,progress=progress)

    def test_progress_counts_only_current_turn_and_excludes_payloads(self):
        self.add_turn('b'*32)
        final=self.events.pop()
        sample=dict(sessionId=self.sid,cwd=str(wb.ROOT),callId='fixture',providerData=dict(conversationRequestId='b'*32))
        self.events.append(dict(sample,type='function_call',arguments='private'))
        turn=self.read(progress=True)
        self.assertEqual((turn['previous'],turn['status']),('a'*32,'running'))
        self.assertEqual(turn['progress'],dict(source='workbuddy-history',total=1,results=0,messages=1))
        self.assertNotIn('private',json.dumps(turn))
        self.assertNotIn('answer',turn)
        with patch.dict(self.events[-1],type='function_call_result'):
            with self.assertRaises(RuntimeError):self.read(progress=True)
        self.events.append(dict(sample,type='function_call_result',output='private',timestamp=12345))
        with patch.dict(self.events[-1],type='function_call'):
            with self.assertRaises(RuntimeError):self.read(progress=True)
        self.events.append(self.events[-1])
        with self.assertRaises(RuntimeError):self.read(progress=True)
        self.events.pop()
        with patch.dict(self.events[-1],sessionId=str(uuid.uuid4())):
            with self.assertRaises(RuntimeError):self.read(progress=True)
        self.events.append(final)
        self.assertEqual(self.read(progress=True)['progress']['results'],1)
        self.assertEqual(self.read(progress=True)['updated'],12345)
        self.assertEqual(self.read(progress=True)['status'],'complete')
        final['stopReason']='cancelled'
        self.assertEqual(self.read(progress=True)['status'],'cancelled')

    def test_next_only(self):
        prior=self.read()
        self.assertNotIn('answer',prior)
        self.assertNotIn('answer',self.read(prior['runId'],True))
        self.add_turn('b'*32)
        self.assertEqual(self.read(prior['runId'],True)['answer'],'reply b')
        self.add_turn('c'*32)
        with self.assertRaises(RuntimeError):self.read(prior['runId'])
        with self.assertRaises(RuntimeError):self.read('f'*32)

    def test_latest_input(self):
        self.add_turn('b'*32)
        self.events[-4]['content'][0]['text']='<user_query>new\r\nquery</user_query>'
        turn=self.read()
        self.assertEqual(turn['turns'],2)
        self.assertEqual(turn['inputSha256'],hashlib.sha256(b'new\nquery').hexdigest())

    def test_incomplete_or_cancelled(self):
        self.events[-1]['stopReason']='cancelled'
        with self.assertRaises(RuntimeError):self.read()
        self.events.pop()
        self.assertEqual(self.read()['status'],'settling')
        self.log.write_text('{',encoding='utf8')
        self.assertEqual(wb.desktop_turn(self.log,self.sid,'sample-model')['status'],'settling')

    def test_wrong_session_directory_model_or_turn(self):
        for event,key in [(self.events[0],'sessionId'),(self.events[-1],'cwd'),
                          (self.events[-2]['providerData'],'model'),(self.events[-1],'requestId')]:
            with patch.dict(event,{key:'wrong'}):
                with self.assertRaises(RuntimeError):self.read()


class ProjectSelectionTests(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(dir=wb.os.environ['TEMP'])
        self.addCleanup(tmp.cleanup)
        # Windows CI may expose TEMP through a short alias. Use its physical path for the valid fixture.
        self.folder=Path(tmp.name).resolve(strict=True)/'项目 one'
        self.folder.mkdir()
        self.db=sqlite3.connect(':memory:')
        self.addCleanup(self.db.close)
        self.db.row_factory=sqlite3.Row
        self.db.execute('create table spaces(id,name,user_id,transport,status,deleted_at,device_id,primary_folder_path,create_folder_path)')
        self.db.execute("insert into spaces values(?,?,'me','local','active',null,'this',?,null)",(str(uuid.uuid4()),'myproject',str(self.folder)))

    def target(self,value):
        return wb.resolve_target(self.db,'me',value)

    def test_alias_and_path(self):
        self.assertEqual(self.target('MyProject'),self.target(str(self.folder)))
        self.assertIsNone(self.target(str(self.folder.parent))['spaceId'])
        for value in ['missing','../bad',str(self.folder/'missing')]:
            with self.assertRaises((ValueError,RuntimeError)):self.target(value)

    def test_duplicate_inactive_and_other_owner(self):
        self.db.execute('insert into spaces select * from spaces')
        with self.assertRaises(RuntimeError):self.target('myproject')
        self.db.execute("delete from spaces where rowid=2")
        self.db.execute("update spaces set status='inactive'")
        with self.assertRaises(RuntimeError):self.target('myproject')
        self.db.execute("update spaces set user_id='other'")
        with self.assertRaises(RuntimeError):self.target('myproject')


if __name__=='__main__':unittest.main()
