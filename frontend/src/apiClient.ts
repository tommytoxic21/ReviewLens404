export async function request<T>(
  path: string,
  token: string,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...init?.headers,
    },
  });

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);

    const bodyRecord =
      body && typeof body === 'object'
        ? (body as Record<string, unknown>)
        : undefined;

    const issueMessage =
      bodyRecord && Array.isArray(bodyRecord.issues)
        ? bodyRecord.issues
            .flatMap((issue) =>
              issue &&
              typeof issue === 'object' &&
              'message' in issue &&
              typeof issue.message === 'string'
                ? [issue.message]
                : [],
            )
            .join(' ')
        : '';

    const message =
      issueMessage ||
      (bodyRecord && typeof bodyRecord.error === 'string'
        ? bodyRecord.error
        : `Request failed (${response.status}).`);

    throw new Error(message);
  }

  if (response.status === 204) return undefined as T;

  return response.json() as Promise<T>;
}
