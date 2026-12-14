#!/bin/sh
set -eu
cd "$(dirname "$0")"
project="detroit-business-test-$(openssl rand -hex 6)"
pg="$project-pg"
worker="$project-worker"
cleanup() {
  docker rm -fv "$worker" "$pg" >/dev/null 2>&1 || :
  docker volume rm "$project-journal" "$project-out" >/dev/null 2>&1 || :
  docker network rm "$project" >/dev/null 2>&1 || :
  docker image rm "$project" >/dev/null 2>&1 || :
}
trap cleanup EXIT
trap 'exit 1' INT TERM
POSTGRES_PASSWORD=$(openssl rand -hex 18)
PLANT_EVENTS_PASSWORD=$(openssl rand -hex 18)
POSTGRES_READER_PASSWORD=$(openssl rand -hex 18)
PGPASSWORD=$(openssl rand -hex 18)
export POSTGRES_PASSWORD PLANT_EVENTS_PASSWORD POSTGRES_READER_PASSWORD PGPASSWORD
docker build -qt "$project" .
docker network create --internal "$project" >/dev/null
docker run -d --network "$project" --name "$pg" -e POSTGRES_USER=detroit_owner -e POSTGRES_DB=acme \
  -e POSTGRES_PASSWORD -e PLANT_EVENTS_PASSWORD -e POSTGRES_READER_PASSWORD -e PGPASSWORD postgres:16-alpine >/dev/null
psql() { docker exec -i "$pg" psql -XqAt -v ON_ERROR_STOP=1 -U detroit_owner -d acme "$@"; }
wait_for() {
  for _ in $(seq 1 40); do
    if "$@"; then return; fi
    sleep 1
  done
  docker logs "$worker" >&2 || :
  echo "Timed out waiting for $*" >&2
  exit 1
}
wait_for docker exec "$pg" pg_isready -h localhost -U detroit_owner -d acme
psql < ../postgresql/init.sql
for _ in 1 2; do
  { printf '\\getenv business_password PGPASSWORD\n'; cat ../postgresql/business.sql; } | psql
done
psql < ../postgresql/operations.sql
psql < ../postgresql/operations.test.sql
fixture() {
  docker run -i --rm --network none -v "$project-journal:/journal" -v "$project-out:/out" "$project" bun -
}
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
db.exec(`CREATE TABLE order_requests(sequence INTEGER PRIMARY KEY,runId,flow,lotSeq,productCode,quantity,requestedAt,orderId,acceptedAt);
INSERT INTO order_requests VALUES(1,'f32ba6d2-d60c-457e-b1e3-b52093e50591','detroit',1,'DET-A',2,'2025-01-01T00:00:00.000Z',NULL,NULL);
CREATE TABLE completions(sequence INTEGER PRIMARY KEY,version,flow,runId,lotSeq,productCode,serialId,serialSeq,station,disposition,recordedAt,history);
INSERT INTO completions VALUES(1,1,'detroit','legacy',1,'DET-A','legacy:1',1,'cnc-op10','scrap','2024-12-01T00:00:00.000Z','[]');`);
JS
docker run -d --network "$project" --name "$worker" -e PGHOST="$pg" -e PGDATABASE=acme -e PGUSER=detroit_business -e PGPASSWORD \
  -e JOURNAL_PATH=/journal/plant.sqlite -e RELEASE_PATH=/out/order.json -v "$project-journal:/journal:ro" -v "$project-out:/out" "$project" >/dev/null
released() { docker exec "$worker" test -s /out/order.json; }
wait_for released
docker stop -t 1 "$worker" >/dev/null
fixture <<'JS'
import {unlinkSync} from 'node:fs';
unlinkSync('/out/order.json');
JS
docker start "$worker" >/dev/null
wait_for released
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId,orderId,material,revision}=await Bun.file('/out/order.json').json();
if(material!=='4140'||revision!=='A1'||orderId!==`DET-${runId}-1`) throw Error('Wrong release');
db.transaction(()=>{
 db.run(`UPDATE order_requests SET orderId=?, acceptedAt='2025-01-01T00:00:01.000Z'`,[orderId]);
 const history=[];
 for(const station of ['acme-detroit-cnc-op10','acme-detroit-cnc-op20','acme-detroit-robot-transfer','acme-detroit-press-op40','acme-detroit-conveyor-inspect','acme-detroit-robot-pack']){
  const inspection=station.endsWith('conveyor-inspect') ? {unit:'mm',lower:39.98,upper:40.02,readings:[
    {attempt:1,time:58,measured:40.019,decision:'recheck'}, {attempt:2,time:60,measured:40.01,decision:'accept'}]} : undefined;
  history.push({station,disposition:'good',inspection});
  db.run(`INSERT INTO completions VALUES(NULL,1,'detroit',?,1,'DET-A',?,1,?,'good','2025-01-01T00:01:00.000Z',?)`,[runId,runId+':1',station,JSON.stringify(history)]);
 }
 db.run(`INSERT INTO completions VALUES(NULL,1,'detroit',?,1,'DET-A',?,2,'cnc-op10','scrap','2025-01-01T00:01:00.000Z',?)`,[runId,runId+':2',JSON.stringify([{station:'cnc-op10',disposition:'scrap'}])]);
})();
JS
psql <<'SQL'
SET ROLE acme;
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms)
SELECT 'case-1',s,'Detroit','compressor-001','pressure',5,'press-op40','Low pressure',1735689601000
FROM unnest(ARRAY['closed','open','open']) s;
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms)
SELECT 'invalid-'||ms,'open','Detroit','compressor-001','pressure',5,'press-op40','Invalid time',ms
FROM unnest(ARRAY['-9223372036854775808'::bigint,9223372036854775807]) ms;
SQL
balanced() {
  [ "$(psql -c "SET ROLE acme_reader; SELECT ops_orders.status,ops_orders.consumed,ops_orders.shipped,ops_orders.scrapped,(SELECT count(*) FROM ops_service),(SELECT count(*) FROM ops_parts),ops_inventory.available,ops_inventory.reserved,ops_inventory.on_hand FROM ops_orders JOIN ops_inventory USING(material)")" = 'complete|2|1|1|1|7|99998|0|99998' ]
}
wait_for balanced
run=f32ba6d2-d60c-457e-b1e3-b52093e50591
audit() { docker exec "$worker" bun audit.ts "$@"; }
audit "$run" "$run:1" gauge-1 40.020 2025-01-01T00:01:01.000Z
[ "$(psql -c "SET ROLE acme_reader; SELECT escaped,lower_mm,upper_mm,inspected_at<measured_at,measured_at<recorded_at FROM ops_quality_audits")" = 'f|39.98|40.02|t|t' ]
[ "$(psql -c 'SELECT count(*) FROM ops_containment')" = 0 ]
[ "$(psql -c "SET ROLE acme_reader; SELECT string_agg(step->>'station', ',' ORDER BY n) FROM ops_parts CROSS JOIN LATERAL jsonb_array_elements(history) WITH ORDINALITY AS steps(step,n) WHERE station='robot-pack'")" = 'cnc-op10,cnc-op20,robot-transfer,press-op40,conveyor-inspect,robot-pack' ]
docker stop -t 1 "$worker" >/dev/null
psql -c 'UPDATE business_cursor SET completion_seq=0'
docker start "$worker" >/dev/null
replayed() { [ "$(psql -c 'SELECT completion_seq FROM business_cursor')" = 8 ]; }
wait_for replayed
balanced
docker exec "$worker" bun main.ts --health
[ "$(psql -c "SELECT has_table_privilege('acme_reader','business_receipts','SELECT') OR has_table_privilege('acme','business_orders','INSERT') OR has_table_privilege('detroit_business','correlation_events','INSERT') OR has_schema_privilege('detroit_business','public','CREATE')")" = f ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
db.transaction(()=>{
 const {runId}=db.query('SELECT runId FROM order_requests').get();
 db.run(`INSERT INTO order_requests VALUES(2,?,'detroit',2,'DET-B',2,'2025-01-02T00:00:00.000Z',?,'2025-01-02T00:00:01.000Z')`,[runId,`DET-${runId}-2`]);
 db.run(`INSERT INTO completions VALUES(NULL,1,'detroit',?,2,'DET-B',?,3,'robot-pack','good','2025-01-02T00:01:00.000Z',?)`,[runId,runId+':3',JSON.stringify([{station:'robot-pack',disposition:'good'}])]);
 db.exec(`INSERT INTO order_requests VALUES(3,'ffa77748-7df7-4414-b99e-361af585ed95','detroit',1,'DET-A',2,'2025-01-03T00:00:00.000Z',NULL,NULL),
 (4,'24c369bb-93f5-4515-b329-ca1261a76bea','detroit',1,'DET-A',2,'2025-01-04T00:00:00.000Z',NULL,NULL)`);
})();
JS
unresolved() {
  [ "$(psql -c "SELECT string_agg(status || ':' || shipped, ',' ORDER BY planned_at) FROM ops_orders")" = 'complete:1,gap:0,interrupted:0,reserved:0' ]
}
wait_for unresolved
[ "$(psql -c "SET ROLE acme_reader; SELECT previous_state FROM ops_parts WHERE serial_id='$run:3'")" = gap ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId}=db.query('SELECT runId FROM order_requests WHERE sequence=4').get();
db.transaction(()=>{
 db.run(`UPDATE order_requests SET orderId=?,acceptedAt='2025-01-04T00:00:01.000Z' WHERE sequence=4`,[`DET-${runId}-1`]);
 db.run(`INSERT INTO order_requests VALUES(5,?,'detroit',2,'DET-B',100000,'2025-01-04T00:02:00.000Z',NULL,NULL)`,[runId]);
 const history=[];
 for(const station of ['cnc-op10','cnc-op20','robot-transfer','press-op40','conveyor-inspect']){
  history.push({station,disposition:'good'});
  db.run(`INSERT INTO completions VALUES(NULL,1,'detroit',?,1,'DET-A',?,1,?,'good','2025-01-04T00:01:00.000Z',?)`,[runId,runId+':1',station,JSON.stringify(history)]);
 }
})();
JS
shortage() { docker logs "$worker" 2>&1 | grep -q 'Insufficient 4340 stock'; }
wait_for shortage
[ "$(psql -c 'SELECT completion_seq FROM business_cursor')" = 14 ]
psql -c "INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms) VALUES('case-2','open','Detroit','compressor-001','pressure',5,'press-op40','Low pressure',1735949000000)"
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId}=db.query('SELECT runId FROM order_requests WHERE sequence=4').get();
db.run(`INSERT INTO completions VALUES(16,1,'detroit',?,1,'DET-A',?,2,'cnc-op10','scrap','2025-01-04T00:04:00.000Z',?)`,[runId,runId+':2',JSON.stringify([{station:'cnc-op10',disposition:'scrap'}])]);
JS
gap() { docker logs "$worker" 2>&1 | grep -q 'Missing completion sequence 15'; }
wait_for gap
[ "$(psql -c 'SELECT request_seq,completion_seq FROM business_cursor')" = '4|14' ]
if docker exec "$worker" bun main.ts --health; then exit 1; fi
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId,history}=db.query('SELECT runId,history FROM completions WHERE sequence=14').get();
db.run(`INSERT INTO completions VALUES(15,1,'detroit',?,1,'DET-A',?,1,'robot-pack','good','2025-01-04T00:03:00.000Z',?)`,[runId,runId+':1',JSON.stringify([...JSON.parse(history),{station:'robot-pack',disposition:'good'}])]);
JS
drained() {
  [ "$(psql -c "SELECT status,consumed,shipped,scrapped,(SELECT count(*) FROM ops_service),(SELECT count(*) FROM ops_orders) FROM ops_orders ORDER BY planned_at DESC LIMIT 1")" = 'complete|2|1|1|2|4' ]
}
wait_for drained
if released; then exit 1; fi
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
db.exec(`INSERT INTO order_requests VALUES(6,'77efcf3d-c08c-40e3-bc43-2cc45259c47d','detroit',1,'DET-A',99997,'2025-01-05T00:00:00.000Z',NULL,NULL)`);
JS
new_shortage() { docker logs "$worker" 2>&1 | grep -q 'Insufficient 4140 stock'; }
wait_for new_shortage
psql -c "INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms) VALUES('case-3','open','Detroit','compressor-001','pressure',5,'press-op40','Check air',1736035201000)"
retried() { [ "$(docker logs "$worker" 2>&1 | grep -c 'Insufficient 4140 stock')" -ge 2 ]; }
wait_for retried
[ "$(psql -c 'SELECT count(*) FROM ops_service')" = 2 ]
funded_at=$(psql -c 'SELECT clock_timestamp()')
psql -c "UPDATE business_stock SET opening=100001 WHERE material='4140'"
wait_for released
[ "$(psql -c "SET ROLE acme_reader; SELECT state,source_at=CASE state WHEN 'reserved' THEN '2025-01-05 00:00:00+00'::timestamptz ELSE '2025-01-05 00:00:01+00'::timestamptz END,occurred_at>='$funded_at' FROM ops_business_audit WHERE run_id='77efcf3d-c08c-40e3-bc43-2cc45259c47d' ORDER BY state")" = 'proposed|t|t
reserved|t|t' ]
psql -c "INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms) VALUES('case-3','closed','Detroit','compressor-001','pressure',7,'press-op40','Air restored',1736035201000)"
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
db.exec(`INSERT INTO order_requests VALUES(7,'58a62d88-c41a-43a0-82c5-8e46ebdc1938','detroit',1,'DET-A',99997,'2025-01-06T00:00:00.000Z',NULL,NULL)`);
JS
superseded() { [ "$(psql -c 'SELECT request_seq FROM business_cursor')" = 7 ]; }
wait_for superseded
[ "$(psql -c "SELECT count(*),min(run_id) FROM ops_service WHERE occurred_at='2025-01-05 00:00:01+00'")" = '1|77efcf3d-c08c-40e3-bc43-2cc45259c47d' ]
[ "$(psql -c "SELECT available,reserved,consumed FROM ops_inventory WHERE material='4140'")" = '0|99997|4' ]
[ "$(psql -c "SELECT reserved FROM ops_inventory WHERE material='4340'")" = 2 ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId}=db.query('SELECT runId FROM order_requests WHERE sequence=7').get();
db.transaction(()=>{
 db.run(`UPDATE order_requests SET orderId=?,acceptedAt='2025-01-06T00:00:01.000Z' WHERE sequence=7`,[`DET-${runId}-1`]);
 db.run(`INSERT INTO completions VALUES(17,1,'detroit',?,1,'DET-B',?,1,'cnc-op10','scrap','2025-01-06T00:01:00.000Z',?)`,[runId,runId+':1',JSON.stringify([{station:'cnc-op10',disposition:'scrap'}])]);
})();
JS
wrong_product() { docker logs "$worker" 2>&1 | grep -q 'Product mismatch at completion 17'; }
wait_for wrong_product
[ "$(psql -c 'SELECT completion_seq FROM business_cursor')" = 16 ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
new Database('/journal/plant.sqlite').exec(`UPDATE completions SET productCode='DET-A',recordedAt='2025-01-06T00:00:00.000Z' WHERE sequence=17`);
JS
early() { docker logs "$worker" 2>&1 | grep -q 'Completion 17 precedes acceptance'; }
wait_for early
[ "$(psql -c 'SELECT completion_seq FROM business_cursor')" = 16 ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
new Database('/journal/plant.sqlite').exec(`UPDATE completions SET recordedAt='2025-01-06T00:01:00.000Z' WHERE sequence=17`);
JS
repaired() { [ "$(psql -c 'SELECT completion_seq FROM business_cursor')" = 17 ]; }
wait_for repaired
[ "$(psql -c "SELECT count(*) FROM ops_business_audit WHERE previous_state='reserved' AND state='released' AND run_id='77efcf3d-c08c-40e3-bc43-2cc45259c47d'")" = 1 ]
[ "$(psql -c "SELECT available,reserved,consumed FROM ops_inventory WHERE material='4140'")" = '0|99996|5' ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
new Database('/journal/plant.sqlite').exec(`INSERT INTO order_requests VALUES(8,'f03e8015-f127-40ce-8846-3bd41541edc2','detroit',1,'DET-A',2,'2025-01-07T00:00:00.000Z',NULL,NULL)`);
JS
unfunded() { [ "$(psql -c 'SELECT max(request_seq) FROM business_requests')" = 8 ]; }
wait_for unfunded
psql -c "INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms) VALUES('case-4','open','Detroit','compressor-001','pressure',5,'press-op40','Check air',1736208000000)"
fixture <<'JS'
import {Database} from 'bun:sqlite';
new Database('/journal/plant.sqlite').exec(`INSERT INTO order_requests VALUES(9,'b8cebd70-7438-48e0-a70a-c602e0289b77','detroit',1,'DET-B',2,'2025-01-08T00:00:00.000Z',NULL,NULL)`);
JS
successor() { [ "$(psql -c 'SELECT request_seq FROM business_cursor')" = 9 ]; }
wait_for successor
attributed() {
  [ "$(psql -c "SELECT count(*),min(run_id) FROM ops_service WHERE occurred_at='2025-01-07 00:00:00+00'")" = '1|f03e8015-f127-40ce-8846-3bd41541edc2' ]
}
attributed
psql <<'SQL'
UPDATE business_stock SET opening=opening+2 WHERE material='4140';
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms,ended_ms)
SELECT 'case-4','closed','Detroit','compressor-001','pressure',7,'press-op40','Recovered',1736208000000,1736208003000 FROM generate_series(1,2);
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms)
VALUES('case-5','open','Detroit','compressor-001','pressure',5,'press-op40','Check air',1736294400000);
SQL
processed_close() { [ "$(psql -c "SELECT count(*) FROM ops_service WHERE run_id='b8cebd70-7438-48e0-a70a-c602e0289b77'")" = 1 ]; }
wait_for processed_close
attributed
[ "$(psql -c "SELECT count(*) FROM ops_orders WHERE run_id='f03e8015-f127-40ce-8846-3bd41541edc2'")" = 0 ]
[ "$(psql -c "SELECT available,reserved,consumed FROM ops_inventory WHERE material='4140'")" = '2|99996|5' ]
reject_audit() {
  if audit "$@"; then echo "Accepted invalid audit $*" >&2; exit 1; fi
}
at=2025-01-01T00:02:00.000Z
reject_audit "$run" "$run:1" gauge-2 40.021 2025-01-01T00:01:00.000Z
reject_audit "$run" "$run:1" gauge-2 40.021 2999-01-01T00:02:00.000Z
reject_audit "$run" "$run:1" gauge-2 40.021mm "$at"
reject_audit "$run" "$run:2" gauge-2 40.021 "$at"
reject_audit "$run" "$run:1" gauge-1 40.021 "$at"
audit "$run" "$run:1" gauge-2 40.021 "$at"
audit "$run" "$run:1" gauge-2 40.021 "$at" | grep -q '"replay":true'
reject_audit "$run" "$run:1" gauge-3 40.021 "$at"
[ "$(psql -c 'SELECT count(*),count(*) FILTER (WHERE escaped) FROM ops_quality_audits')" = '2|1' ]
[ "$(psql -c "SET ROLE acme_reader; SELECT string_agg(scope,',' ORDER BY serial_id) FROM ops_containment WHERE status='proposed'")" = 'trace-back,scrapped' ]
[ "$(psql -c "SELECT count(*) FROM ops_business_audit WHERE cause='audit:gauge-2' AND state='proposed'")" = 1 ]
[ "$(psql -c "SELECT shipped,scrapped,history #>> '{-1,inspection,readings,-1,measured}' FROM ops_orders JOIN ops_parts USING(run_id,order_id) WHERE serial_id='$run:1' AND station='conveyor-inspect'")" = '1|1|40.01' ]
[ "$(psql -c "SELECT available,reserved,consumed FROM ops_inventory WHERE material='4140'")" = '2|99996|5' ]
other=58a62d88-c41a-43a0-82c5-8e46ebdc1938
reject_audit "$other" "$run:1" wrong-run 40.021 "$at"
psql <<'SQL'
INSERT INTO business_receipts
SELECT 100+n,o.order_id,o.run_id||':'||n,'conveyor-inspect','good','2025-01-06 00:02+00',
  CASE n WHEN 3 THEN jsonb_set(r.history,'{-1,inspection,unit}','"inch"')
         WHEN 4 THEN jsonb_set(r.history,'{-1,inspection,lower}','39.95')
         WHEN 5 THEN jsonb_set(r.history,'{-1,inspection,readings,-1,measured}','"40.01"')
         WHEN 6 THEN jsonb_set(r.history,'{-1,inspection,readings,-1,decision}','"reject"')
         WHEN 7 THEN jsonb_set(r.history,'{-1,inspection,readings}',
           '[{"attempt":1,"time":60,"measured":40.019,"decision":"accept"}]')
         WHEN 8 THEN jsonb_set(r.history,'{-1,inspection,readings,0,measured}','50')
         WHEN 9 THEN jsonb_set(r.history,'{-1,inspection,readings}',
           '[{"attempt":1,"time":60,"measured":40.017,"decision":"accept"}]')
         WHEN 10 THEN jsonb_set(r.history,'{-1,inspection,readings}',
           '[{"attempt":1,"time":60,"measured":39.983,"decision":"accept"}]')
         WHEN 11 THEN jsonb_set(r.history,'{-1,inspection,readings,0,measured}','40.022')
         WHEN 12 THEN jsonb_set(r.history,'{-1,inspection,readings,0,measured}','40.023')
         ELSE r.history END, 'press-op40'
FROM business_orders o CROSS JOIN business_receipts r CROSS JOIN generate_series(2,12) n
WHERE o.request_seq=7 AND r.station='conveyor-inspect' AND r.serial_id='f32ba6d2-d60c-457e-b1e3-b52093e50591:1';
SQL
for n in 3 4 5 6 7 8 12; do
  reject_audit "$other" "$other:$n" "invalid-$n" 39.97 2025-01-06T00:03:00.000Z
done
for n in 9 10 11; do
  audit "$other" "$other:$n" "boundary-$n" 40.01 2025-01-06T00:03:00.000Z
done
audit "$other" "$other:2" gauge-3 39.97 2025-01-06T00:03:00.000Z
[ "$(psql -c "SELECT count(*) FROM ops_containment WHERE audit_id='gauge-3' AND scope='unsent-candidate' AND serial_id<>escaped_serial_id")" = 10 ]
[ "$(psql -c "SELECT has_table_privilege('detroit_business','business_quality_audits','UPDATE,DELETE') OR has_table_privilege('acme_reader','business_quality_audits','SELECT') OR has_table_privilege('acme','business_quality_audits','INSERT')")" = f ]
docker stop -t 1 "$worker" >/dev/null
covered=$(psql -c 'SELECT receipts_through FROM business_cursor')
[ -n "$covered" ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const run='c59f9f2b-c3c0-4275-961b-64a7cd3a8681';
db.run(`INSERT INTO completions VALUES(18,1,'detroit',?,1,'DET-B',?,1,'cnc-op10','scrap','2025-01-09T00:01:00.000Z',?)`,[run,run+':1',JSON.stringify([{station:'cnc-op10',disposition:'scrap'}])]);
JS
docker start "$worker" >/dev/null
missing_request() { docker logs "$worker" 2>&1 | grep -q 'Missing accepted order at completion 18'; }
wait_for missing_request
[ "$(psql -c 'SELECT completion_seq,receipts_through FROM business_cursor')" = "17|$covered" ]
docker stop -t 1 "$worker" >/dev/null
failures=$(docker logs "$worker" 2>&1 | grep -c 'Missing accepted order at completion 18')
fixture <<'JS'
import {Database} from 'bun:sqlite';
new Database('/journal/plant.sqlite').exec(`UPDATE completions SET recordedAt='2024-12-31T23:59:59.000Z' WHERE sequence=18`);
JS
docker start "$worker" >/dev/null
backdated() { [ "$(docker logs "$worker" 2>&1 | grep -c 'Missing accepted order at completion 18')" -gt "$failures" ]; }
wait_for backdated
[ "$(psql -c 'SELECT completion_seq,receipts_through FROM business_cursor')" = "17|$covered" ]
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const {runId}=db.query('SELECT runId FROM completions WHERE sequence=18').get();
db.transaction(()=>{
 db.exec(`UPDATE completions SET recordedAt='2025-01-09T00:01:00.000Z' WHERE sequence=18`);
 db.run(`INSERT INTO order_requests VALUES(10,?,'detroit',1,'DET-B',2,'2025-01-09T00:00:00.000Z',?,'2025-01-09T00:00:01.000Z')`,[runId,`DET-${runId}-1`]);
 db.exec(`INSERT INTO order_requests VALUES
 (11,'d42518ad-e62e-43c6-b3ed-387a36ef946c','detroit',1,'DET-B',2,'2025-01-10T00:00:00.000Z',NULL,NULL),
 (12,'dfeb3951-ee73-4f25-93fe-a28beee8152c','detroit',1,'DET-B',2,'2025-01-10T00:00:00.000Z',NULL,NULL)`);
})();
JS
restored() { [ "$(psql -c "SELECT completion_seq,receipts_through>'$covered', (SELECT count(*) FROM business_receipts WHERE source_seq=18) FROM business_cursor")" = '18|t|1' ]; }
wait_for restored
psql <<'SQL'
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms)
SELECT 'anchor-'||ms,'open','Detroit','compressor-001','pressure',5,'press-op40','Anchor check',ms
FROM unnest(ARRAY[1736467200000,1736467199999]) ms;
SQL
before_tie() { [ "$(psql -c "SELECT count(*) FROM ops_service WHERE occurred_at='2025-01-09 23:59:59.999+00' AND run_id='c59f9f2b-c3c0-4275-961b-64a7cd3a8681'")" = 1 ]; }
wait_for before_tie
[ "$(psql -c "SELECT count(*) FROM ops_service WHERE occurred_at>='2025-01-10 00:00:00+00'")" = 0 ]
docker stop -t 1 "$worker" >/dev/null
fixture <<'JS'
import {Database} from 'bun:sqlite';
const db=new Database('/journal/plant.sqlite');
const a='79da5843-209d-4696-84af-d87aa5d51aca';
db.run(`INSERT INTO order_requests VALUES
 (13,?,'detroit',1,'DET-B',3,'2025-01-11T00:00:00.000Z',?,'2025-01-11T00:00:01.000Z'),
 (14,?,'detroit',2,'DET-A',3,'2025-01-12T00:00:00.000Z',?,'2025-01-12T00:00:01.000Z'),
 (15,'d646aa28-994e-4228-88fd-8e9d6d2d60a0','detroit',1,'DET-B',3,'2025-01-13T00:00:00.000Z',NULL,NULL)`,[a,`DET-${a}-1`,a,`DET-${a}-2`]);
JS
psql <<'SQL'
INSERT INTO correlation_events(event_id,status,site,root_asset,root_signal,root_value,affected_assets,summary,started_ms)
VALUES('successor','open','Detroit','compressor-001','pressure',5,'press-op40','Successor incident',1736726401000);
SQL
docker start "$worker" >/dev/null
blocked_lot() { [ "$(psql -c 'SELECT request_seq FROM business_cursor')" = 13 ]; }
wait_for blocked_lot
[ "$(psql -c "SELECT count(*) FROM ops_service WHERE reason='Successor incident'")" = 0 ]
psql -c "UPDATE business_stock SET opening=opening+3 WHERE material='4140'"
recovered() { [ "$(psql -c 'SELECT request_seq FROM business_cursor')" = 15 ]; }
wait_for recovered
[ "$(psql -c "SELECT count(*),min(run_id) FROM ops_service WHERE reason='Successor incident'")" = '1|d646aa28-994e-4228-88fd-8e9d6d2d60a0' ]
echo 'Business restart, replay, stock, gaps, service, audits, containment and permissions passed.'
