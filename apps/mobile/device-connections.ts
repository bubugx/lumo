import { DeviceRegistry } from "@lumo/protocol/device-registry";
import { PairingRepository, type DeviceRepository } from "./pairing-repository";
import { Connection } from "./connection-core";
import * as Crypto from "expo-crypto";
export class DeviceConnections extends DeviceRegistry {
  constructor(repository: DeviceRepository = new PairingRepository()) {
    super(repository, () => new Connection(false), Crypto.randomUUID);
  }
}
