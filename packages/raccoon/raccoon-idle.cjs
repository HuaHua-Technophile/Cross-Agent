'use strict';
function idle(db) {
  const busy = db
    .prepare(
      `SELECT 1 FROM sessions s WHERE s.available=1 AND (
    json_extract(s.payload_json,'$.clientPendingHistoryRunId') IS NOT NULL OR
    json_extract(s.payload_json,'$.clientBinding.historyEdit') IS NOT NULL OR
    json_array_length(s.payload_json,'$.clientSupplementDrafts')>0 OR
    EXISTS (SELECT 1 FROM messages m WHERE m.session_id=s.id AND m.active=1 AND
      m.seq=(SELECT max(seq) FROM messages WHERE session_id=s.id AND active=1) AND
      (m.role!='assistant' OR json_extract(m.payload_json,'$.replyPending')=1 OR
       json_extract(m.payload_json,'$.content.replyPending')=1 OR
       json_extract(m.payload_json,'$.content.completionUnverified')=1 OR
       json_extract(m.payload_json,'$.content.persistencePending')=1 OR
       (coalesce(json_extract(m.payload_json,'$.content.status'),'') NOT IN ('complete','interrupted','failed','cancelled')
        AND NOT (
          json_extract(s.payload_json,'$.source') IS 'mobile'
          AND json_extract(m.payload_json,'$.source') IS 'mobile'
          AND json_extract(m.payload_json,'$.status') IS 'done'
          AND json_extract(m.payload_json,'$.type') IS NOT NULL
          AND json_extract(m.payload_json,'$.type') IN ('generate','change_set')
          AND NOT EXISTS (SELECT 1 FROM messages x WHERE x.session_id=s.id AND x.active=1 AND
            (json_extract(x.payload_json,'$.status') IS NOT 'done' OR
             json_extract(x.payload_json,'$.source') IS NOT 'mobile' OR
             json_extract(x.payload_json,'$.replyPending')=1 OR
             json_extract(x.payload_json,'$.completionUnverified')=1 OR
             json_extract(x.payload_json,'$.persistencePending')=1 OR
             json_extract(x.payload_json,'$.content.replyPending')=1 OR
             json_extract(x.payload_json,'$.content.completionUnverified')=1 OR
             json_extract(x.payload_json,'$.content.persistencePending')=1 OR
             (x.role='user' AND NOT EXISTS (SELECT 1 FROM messages y WHERE y.session_id=x.session_id AND y.active=1
               AND y.role='assistant' AND y.seq>x.seq AND json_extract(y.payload_json,'$.source')='mobile'
               AND json_extract(y.payload_json,'$.type')='generate'
               AND json_extract(y.payload_json,'$.runId')=json_extract(x.payload_json,'$.runId')))))
        ))))
    ) LIMIT 1`,
    )
    .get();
  return !busy && !db.prepare('SELECT 1 FROM assistant_stage_checkpoints LIMIT 1').get();
}
module.exports = { idle };
if (require.main === module) {
  const { db } = require('./raccoon-store.cjs').connect();
  try {
    console.log(JSON.stringify(idle(db)));
  } finally {
    db.close();
  }
}
