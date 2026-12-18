/** Fixed-capacity sequence indexed from the oldest retained item. */
export class RingBuffer<T> {
  private readonly slots: T[];
  private start = 0;
  private size = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new RangeError("Capacity must be a positive integer");
    }
    this.slots = [];
    this.slots.length = capacity;
  }

  get length(): number {
    return this.size;
  }

  private slot(index: number): number {
    return (this.start + index) % this.slots.length;
  }

  at(index: number): T | undefined {
    if (!Number.isInteger(index) || index < 0 || index >= this.size) return undefined;
    return this.slots[this.slot(index)];
  }

  /** Appending to a full buffer overwrites its oldest item. */
  push(value: T): void {
    this.slots[this.slot(this.size)] = value;
    if (this.size === this.slots.length) this.start = this.slot(1);
    else this.size++;
  }

  /** Discard the suffix in O(1). Its slots are reused on subsequent writes. */
  truncate(length: number): void {
    if (!Number.isInteger(length) || length < 0 || length > this.size) {
      throw new RangeError("Length must be between zero and the current size");
    }
    this.size = length;
  }

  retain(keep: (value: T, index: number) => boolean): void {
    let write = 0;
    for (let read = 0; read < this.size; read++) {
      const item = this.slots[this.slot(read)];
      if (keep(item, read)) this.slots[this.slot(write++)] = item;
    }
    this.size = write;
  }
}
