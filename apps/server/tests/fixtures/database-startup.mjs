import { parentPort, workerData } from "node:worker_threads";
import { database } from "../../src/database.ts";
parentPort.postMessage("ready");
Atomics.wait(new Int32Array(workerData.gate), 0, 0);
const db = database(workerData.path);
db.prepare("INSERT INTO audit(actor,action,target,created) VALUES(?,'startup','probe',1)").run(
  String(workerData.id),
);
db.close();
parentPort.postMessage("done");
