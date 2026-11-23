export interface CloudSaveEnvelope {
  version: 1;
  savedAt: number;
  json: string;
}

export function isCloudSaveEnvelope(value: unknown): value is CloudSaveEnvelope {
  if (!value || typeof value !== 'object') return false;
  const raw = value as Partial<CloudSaveEnvelope>;
  return (
    raw.version === 1 &&
    typeof raw.savedAt === 'number' &&
    Number.isFinite(raw.savedAt) &&
    raw.savedAt >= 0 &&
    typeof raw.json === 'string' &&
    raw.json.length > 0
  );
}
