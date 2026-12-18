/** Fixed-capacity sequence indexed from the oldest retained item. */
export class RingBuffer<T> {
  private readonly slots: T[] = [];
  private start = 0;
  private size = 0;

  constructor(capacity: number) {
    if (!Number.isInteger(capacity) || capacity < 1) throw new RangeError("Invalid capacity");
    this.slots.length = capacity;
  }

  get length(): number {
    return this.size;
  }

  private slot(index: number): number {
    return (this.start + index) % this.slots.length;
  }

  at(index: number): T | undefined {
    return index >= 0 && index < this.size ? this.slots[this.slot(index)] : undefined;
  }

  /** Replace an entry or append at length, evicting the oldest item when full. */
  write(index: number, value: T): void {
    if (!Number.isInteger(index) || index < 0 || index > this.size)
      throw new RangeError("Invalid index");
    this.slots[this.slot(index)] = value;
    if (index < this.size) return;
    if (this.size === this.slots.length) this.start = this.slot(1);
    else this.size++;
  }

  truncate(length: number): void {
    if (!Number.isInteger(length) || length < 0 || length > this.size)
      throw new RangeError("Invalid length");
    this.size = length;
  }
}
