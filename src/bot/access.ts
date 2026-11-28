/** Invitation-only access: the admin approves each Telegram user. Held in memory, seeded from env. */

export class Access {
  private allowed: Set<number>;
  private pending = new Set<number>();
  private denied = new Set<number>();

  constructor(
    private readonly adminId: number | undefined,
    seed: number[],
  ) {
    this.allowed = new Set(seed);
    if (adminId !== undefined) this.allowed.add(adminId);
  }

  isAdmin(id: number): boolean {
    return this.adminId !== undefined && id === this.adminId;
  }

  isAllowed(id: number): boolean {
    return this.allowed.has(id);
  }

  /** Records a request; true only the first time, so the admin is asked once. */
  request(id: number): boolean {
    if (this.allowed.has(id) || this.pending.has(id) || this.denied.has(id)) return false;
    this.pending.add(id);
    return true;
  }

  approve(id: number): void {
    this.pending.delete(id);
    this.denied.delete(id);
    this.allowed.add(id);
  }

  deny(id: number): void {
    this.pending.delete(id);
    this.denied.add(id);
  }
}

export function parseIds(raw: string | undefined): number[] {
  return (raw ?? "")
    .split(/[,\s]+/)
    .filter(Boolean)
    .map(Number)
    .filter(Number.isSafeInteger);
}
