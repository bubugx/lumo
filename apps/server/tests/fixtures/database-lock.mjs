import { DatabaseSync } from "node:sqlite";
import { parentPort, workerData } from "node:worker_threads";
const db = new DatabaseSync(workerData);
db.exec(
  "BEGIN IMMEDIATE; INSERT INTO audit(actor,action,target,created) VALUES('worker','test','worker',1)",
);
parentPort.postMessage("locked");
setTimeout(() => {
  db.exec("COMMIT");
  db.close();
}, 150);
