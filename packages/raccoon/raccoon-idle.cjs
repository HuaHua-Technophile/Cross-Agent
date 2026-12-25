'use strict';
function idle(db){
  const busy=db.prepare(`SELECT 1 FROM sessions s WHERE s.available=1 AND (
    json_extract(s.payload_json,'$.clientPendingHistoryRunId') IS NOT NULL OR
    json_extract(s.payload_json,'$.clientBinding.historyEdit') IS NOT NULL OR
    json_array_length(s.payload_json,'$.clientSupplementDrafts')>0 OR
    EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.active=1 AND
      m.seq=(SELECT max(seq) FROM messages WHERE session_id=s.id AND active=1) AND
      (m.role!='assistant' OR json_extract(m.payload_json,'$.replyPending')=1 OR
       json_extract(m.payload_json,'$.content.replyPending')=1 OR
       json_extract(m.payload_json,'$.content.completionUnverified')=1 OR
       json_extract(m.payload_json,'$.content.persistencePending')=1 OR
       coalesce(json_extract(m.payload_json,'$.content.status'),'') NOT IN ('complete','interrupted','failed','cancelled')))
    ) LIMIT 1`).get();
  return !busy&&!db.prepare('SELECT 1 FROM assistant_stage_checkpoints LIMIT 1').get();
}
module.exports={idle};
if(require.main===module){
  const {db}=require('./raccoon-store.cjs').connect();
  try{console.log(JSON.stringify(idle(db)))}finally{db.close()}
}
