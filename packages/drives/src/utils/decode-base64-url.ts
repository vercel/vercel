export function decodeBase64Url(base64Url: string) {
  return JSON.parse(
    Buffer.from(
      base64Url.replace(/-/g, '+').replace(/_/g, '/'),
      'base64'
    ).toString('utf8')
  );
}
