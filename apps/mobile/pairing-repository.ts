import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";

export interface KeyValueStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}
export const credentialStorage: KeyValueStorage =
  Platform.OS === "web"
    ? AsyncStorage
    : {
        getItem: SecureStore.getItemAsync,
        setItem: SecureStore.setItemAsync,
        removeItem: SecureStore.deleteItemAsync,
      };

// Device names/selection are metadata. Each pairing secret has its own vault item,
// avoiding native keychain item-size limits as more computers are added.
export interface DeviceRepository {
  readRegistry(): Promise<string | null>;
  writeRegistry(value: string): Promise<void>;
  readLink(id: string): Promise<string | null>;
  writeLink(id: string, value: string): Promise<void>;
  removeLink(id: string): Promise<void>;
  readLegacy(): Promise<string | null>;
  removeLegacy(): Promise<void>;
}
export class PairingRepository implements DeviceRepository {
  constructor(
    private metadata: KeyValueStorage = AsyncStorage,
    private credentials: KeyValueStorage = credentialStorage,
  ) {}
  readRegistry() {
    return this.metadata.getItem("lumo.devices.v1");
  }
  writeRegistry(value: string) {
    return this.metadata.setItem("lumo.devices.v1", value);
  }
  readLink(id: string) {
    return this.credentials.getItem(`lumo.device.${id}`);
  }
  writeLink(id: string, value: string) {
    return this.credentials.setItem(`lumo.device.${id}`, value);
  }
  removeLink(id: string) {
    return this.credentials.removeItem(`lumo.device.${id}`);
  }
  readLegacy() {
    return this.credentials.getItem("lumo.pairing");
  }
  removeLegacy() {
    return this.credentials.removeItem("lumo.pairing");
  }
}
