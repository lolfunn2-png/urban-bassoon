/**
 * Car export/import between saves and dyno copy between slots of the same car model.
 * A car file holds the native car record of one slot (the same bytes {@link swapSlots} exchanges); the slot's own
 * `CAREER_SLOT_<n>` handle and lock flag stay with the target slot.
 */
import {
  checkedSlotBase, dataView, CAR_TYPE_HASH_REL, SLOT_BOUGHT_REL, SLOT_LOCK_REL, SLOT_RECORD_END_REL,
} from './layout.js';
import { ECU_OFF, SETUP_COUNT, SETUP_SIZE, TUNING_OFF } from './dyno.js';
import { isCarBought } from './slots.js';

/** File magic of an exported car (`N2CR`). */
export const CAR_FILE_MAGIC = [0x4e, 0x32, 0x43, 0x52];
/** Current car file version. */
export const CAR_FILE_VERSION = 1;
/** Header bytes: magic 4, version 1, flags 1, reserved 2, payload length 4, car type hash 4, checksum 4. */
export const CAR_FILE_HEADER = 20;
/** Setup bytes that hold the ECU and turbo curves (18 bytes at the end of a setup). */
const CURVE_FIRST = ECU_OFF;

const sum32 = (bytes: Uint8Array): number => {
  let s = 0;
  for (const b of bytes) s = (s + b) >>> 0;
  return s;
};

/** Parsed car file. */
export interface CarFile {
  typeHash: number;
  payload: Uint8Array;
}

/**
 * Exports the car of a slot to a car file.
 * @param data Save bytes. Not mutated.
 * @param slot Slot to export; it must hold a bought car.
 * @returns The car file bytes.
 * @throws RangeError when the slot does not exist or holds no car.
 */
export function exportCar(data: Uint8Array, slot: number): Uint8Array {
  const base = checkedSlotBase(data, slot);
  if (!isCarBought(data, slot)) throw new RangeError('This slot has no car to export.');
  const payload = data.slice(base, base + SLOT_RECORD_END_REL);
  const out = new Uint8Array(CAR_FILE_HEADER + payload.length);
  out.set(CAR_FILE_MAGIC, 0);
  out[4] = CAR_FILE_VERSION;
  const view = dataView(out);
  view.setUint32(8, payload.length, true);
  view.setUint32(12, dataView(payload).getUint32(CAR_TYPE_HASH_REL, true), true);
  view.setUint32(16, sum32(payload), true);
  out.set(payload, CAR_FILE_HEADER);
  return out;
}

/**
 * Validates and unpacks a car file.
 * @param bytes File bytes.
 * @throws RangeError when the file is not a car file, is damaged or has the wrong version.
 */
export function parseCarFile(bytes: Uint8Array): CarFile {
  if (bytes.length < CAR_FILE_HEADER || CAR_FILE_MAGIC.some((b, i) => bytes[i] !== b)) {
    throw new RangeError('This is not a 666editor car file.');
  }
  if (bytes[4] !== CAR_FILE_VERSION) throw new RangeError(`Unsupported car file version ${bytes[4]}.`);
  const view = dataView(bytes);
  const length = view.getUint32(8, true);
  if (length !== SLOT_RECORD_END_REL || bytes.length !== CAR_FILE_HEADER + length) {
    throw new RangeError('The car file has the wrong size.');
  }
  const payload = bytes.slice(CAR_FILE_HEADER);
  if (sum32(payload) !== view.getUint32(16, true)) throw new RangeError('The car file is damaged (checksum mismatch).');
  const typeHash = view.getUint32(12, true);
  if (dataView(payload).getUint32(CAR_TYPE_HASH_REL, true) !== typeHash) throw new RangeError('The car file is damaged (car type mismatch).');
  return { typeHash, payload };
}

/**
 * Imports a car file into a slot. The slot keeps its handle and lock flag; the car is marked as bought.
 * @param data Save bytes. Not mutated.
 * @param slot Target slot.
 * @param file Car file bytes.
 * @returns A new array.
 */
export function importCar(data: Uint8Array, slot: number, file: Uint8Array): Uint8Array {
  const base = checkedSlotBase(data, slot);
  const { payload } = parseCarFile(file);
  const out = data.slice();
  const lock = data[base + SLOT_LOCK_REL];
  out.set(payload, base);
  out[base + SLOT_LOCK_REL] = lock;
  out[base + SLOT_BOUGHT_REL] = 1;
  return out;
}

/** What to copy between two cars' dyno setups. */
export type DynoCopyScope = 'curves' | 'all';

/**
 * Copies dyno setups between two slots holding the same car model.
 * @param data Save bytes. Not mutated.
 * @param from Source slot.
 * @param to Target slot.
 * @param scope `curves` copies the ECU and turbo curves; `all` copies every setup byte (gearing, suspension, tires, nitrous, aero too).
 * @param event Setup index 0–4, or `all` for the five setups.
 * @returns A new array.
 * @throws RangeError when a slot is empty, the slots are the same or the car models differ.
 */
export function copyDynoSetups(data: Uint8Array, from: number, to: number, scope: DynoCopyScope, event: number | 'all'): Uint8Array {
  const a = checkedSlotBase(data, from), b = checkedSlotBase(data, to);
  if (from === to) throw new RangeError('Choose two different slots.');
  if (!isCarBought(data, from) || !isCarBought(data, to)) throw new RangeError('Both slots must hold a car.');
  const view = dataView(data);
  if (view.getUint32(a + CAR_TYPE_HASH_REL, true) !== view.getUint32(b + CAR_TYPE_HASH_REL, true)) {
    throw new RangeError('Dyno can only be copied between the same car model.');
  }
  if (event !== 'all' && !(Number.isInteger(event) && event >= 0 && event < SETUP_COUNT)) throw new RangeError('Unknown dyno event.');
  const out = data.slice();
  const events = event === 'all' ? [...Array(SETUP_COUNT).keys()] : [event];
  const first = scope === 'curves' ? CURVE_FIRST : 0;
  for (const e of events) {
    const off = TUNING_OFF + e * SETUP_SIZE;
    out.set(data.subarray(a + off + first, a + off + SETUP_SIZE), b + off + first);
  }
  return out;
}
