import { BleClient, numberToUUID } from '@capacitor-community/bluetooth-le';
import { t, type Key } from '../i18n';
import { Channel } from './channel';
import { readData, readMaxWatts, readState, UUID, type Notice, type Data, type Reply } from './ftms';
import { readHeartRate, UUID_HEART_RATE, type HeartRateMonitor } from './heartRate';
import type { Trainer } from './trainer';

const [SERVICE, DATA, CONTROL_POINT, STATE, POWER_RANGE] = [UUID.service, UUID.data, UUID.control, UUID.state, UUID.powerRange].map(
  numberToUUID,
) as [
  string,
  string,
  string,
  string,
  string,
];
const [HR_SERVICE, MEASURE] = [UUID_HEART_RATE.service, UUID_HEART_RATE.measurement].map(numberToUUID) as [string, string];

// Some trainers only advertise power (0x1818) even though they have FTMS control.
const POWER = numberToUUID(0x1818);

let prepared: Promise<void> | null = null;
async function prepare(title: string): Promise<void> {
  // Without the plugin's queue: with it, searching for the strap would slow the orders to the trainer, which already have their own channel.
  BleClient.disableQueue();
  prepared ??= BleClient.initialize().catch((e: unknown) => {
    prepared = null;
    throw e;
  });
  await prepared;
  if (!(await BleClient.isEnabled())) throw new Error('BLE powered off');
  await BleClient.setDisplayStrings({
    scanning: t('trainer.scanning'),
    cancel: t('trainer.cancel'),
    availableDevices: title,
    noDeviceFound: t('trainer.noDevice'),
  });
}

/** Connects to the remembered device and, if it isn't there, lets you pick from the list. After the first time it doesn't ask again. */
class Link {
  id: string | null;
  private picked = false;
  constructor(
    private keyName: string,
    private services: string[],
    private title: Key,
  ) {
    this.id = localStorage.getItem(keyName);
  }
  async open(onDrop: () => void): Promise<string> {
    await prepare(t(this.title));
    if (this.id && !this.picked) {
      try {
        await BleClient.getDevices([this.id]);
        return await this.connect(this.id, onDrop);
      } catch {
        this.id = null;
      }
    }
    this.id ??= (await BleClient.requestDevice({ services: this.services })).deviceId;
    return this.connect(this.id, onDrop);
  }
  private async connect(id: string, onDrop: () => void): Promise<string> {
    await BleClient.connect(id, onDrop, { timeout: 8000 });
    this.picked = true;
    localStorage.setItem(this.keyName, id);
    return id;
  }
}

export class TrainerBle implements Trainer {
  maxWatts: number | undefined;
  private link = new Link('trainer.id', [SERVICE, POWER], 'trainer.pickTrainer');
  private receive: (d: Data) => void = () => {};
  private dropout: () => void = () => {};
  private notify: (a: Notice) => void = () => {};
  private channel = new Channel((b) => BleClient.write(this.link.id!, SERVICE, CONTROL_POINT, new DataView(b.buffer as ArrayBuffer)));

  async connect(): Promise<void> {
    const id = await this.link.open(() => {
      this.channel.cutAt();
      this.dropout();
    });
    await BleClient.startNotifications(id, SERVICE, CONTROL_POINT, (d) => this.channel.arrival(d));
    await BleClient.startNotifications(id, SERVICE, DATA, (d) => {
      const o = readData(d);
      if (o) this.receive(o);
    });
    // Optional in the profile: without it, only this app's own limits apply.
    this.maxWatts = await BleClient.read(id, SERVICE, POWER_RANGE, { timeout: 2000 })
      .then(readMaxWatts)
      .catch(() => undefined);
    // Some trainers have no status notifications: then all that's left is to repeat the order.
    await BleClient.startNotifications(id, SERVICE, STATE, (d) => {
      const a = readState(d);
      if (a) this.notify(a);
    }).catch(() => {});
  }
  transmit(command: Uint8Array, deadline?: number): Promise<Reply> {
    return this.channel.transmit(command, deadline);
  }
  onReceive(f: (d: Data) => void): void {
    this.receive = f;
  }
  onDrop(f: () => void): void {
    this.dropout = f;
  }
  onWarn(f: (a: Notice) => void): void {
    this.notify = f;
  }
  async disconnect(): Promise<void> {
    this.channel.cutAt();
    if (this.link.id) await BleClient.disconnect(this.link.id);
  }
}

export class HeartRateBle implements HeartRateMonitor {
  private link = new Link('heartRate.id', [HR_SERVICE], 'trainer.pickStrap');
  private receive: (v: number | null) => void = () => {};
  private dropout: () => void = () => {};
  async connect(): Promise<void> {
    const id = await this.link.open(() => this.dropout());
    await BleClient.startNotifications(id, HR_SERVICE, MEASURE, (d) => this.receive(readHeartRate(d)));
  }
  onReceive(f: (v: number | null) => void): void {
    this.receive = f;
  }
  onDrop(f: () => void): void {
    this.dropout = f;
  }
  async disconnect(): Promise<void> {
    if (this.link.id) await BleClient.disconnect(this.link.id);
  }
}
