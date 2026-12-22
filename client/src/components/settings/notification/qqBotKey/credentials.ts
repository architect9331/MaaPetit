export type Credentials = { appId: string; appSecret: string };

export function credentials(appId: string, appSecret: string): Credentials | undefined {
  const id = appId.trim();
  const secret = appSecret.trim();
  if (!/^[0-9]{1,32}$/.test(id) || !/^[!-~]{1,512}$/.test(secret) || secret.includes(':')) return;
  return { appId: id, appSecret: secret };
}

export function combinedCredentials(text: string) {
  const parts = text.split(':');
  if (parts.length === 2) return credentials(parts[0], parts[1]);
}
