export const PROTOCOL_VERSION: number;
export function sessionModeLocked(session?: {modeLocked?: boolean; messages?: {role: string}[]} | null): boolean;
export const REMOTE_METHODS: string[];
export interface Pairing { server: string; room: string; token: string; key: string }
export interface Packet { v: number; nonce: string; data: string }
export interface RemoteMessage { id?: string; type: string; method?: string; args?: Record<string, unknown>; result?: unknown; error?: string }
export function normalizeServer(input: string): string;
export function pairingLink(server: string, room: string, token: string, key: string): string;
export function pairingCode(server: string, room: string, token: string, key: string): string;
export function parsePairingLink(link: string): Pairing;
export function encode64(bytes: Uint8Array): string;
export function decode64(text: string): Uint8Array;
export function encryptPacket(key: string, room: string, value: unknown, random: (n: number) => Uint8Array): Packet;
export function decryptPacket(key: string, room: string, packet: Packet): unknown;
