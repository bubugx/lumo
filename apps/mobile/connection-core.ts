import { DeviceChannel } from "@lumo/protocol/device-channel";
import { credentialStorage } from "./pairing-repository";
import * as Crypto from "expo-crypto";
import { Platform } from "react-native";
export { emptySnapshot } from "@lumo/protocol/device-channel";
export class Connection extends DeviceChannel {
  constructor(persistPairing = true) {
    super(
      {
        storage: credentialStorage,
        randomBytes: Crypto.getRandomBytes,
        uuid: Crypto.randomUUID,
        name:
          Platform.OS === "ios"
            ? "iPhone"
            : Platform.OS === "android"
              ? "Android 手机"
              : "Lumo 网页控制端",
      },
      persistPairing,
    );
  }
}
