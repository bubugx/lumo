import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
import { DeviceCoordinator } from "@lumo/protocol/coordination";
import { connection } from "./connection";
export const deviceCoordinator = new DeviceCoordinator(
  connection,
  {
    read: () => AsyncStorage.getItem("lumo.coordination.v1"),
    write: (value) => AsyncStorage.setItem("lumo.coordination.v1", value),
  },
  Crypto.randomUUID,
);
