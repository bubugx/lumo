import { localize } from "./mobile-copy";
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
        get name() {
          return Platform.OS === "ios"
            ? "iPhone"
            : Platform.OS === "android"
              ? localize("Android 手机", "Android phone")
              : localize("Lumo 网页控制端", "Lumo web companion");
        },
      },
      persistPairing,
    );
  }
}
