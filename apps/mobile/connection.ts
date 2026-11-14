// Public mobile connection facade. Transport and device lifecycle have separate owners.
export { Connection } from "./connection-core";
export { DeviceConnections } from "./device-connections";
export type * from "./connection-types";
import { DeviceConnections } from "./device-connections";
export const connection = new DeviceConnections();
