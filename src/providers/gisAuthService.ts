import type { ITokenSession } from './types.js';

const TOKEN_SAFETY_BUFFER_MS = 5 * 60 * 1000;

interface GoogleAccountsWindow extends Window {
  google?: {
    accounts?: {
      oauth2?: {
        initTokenClient(config: Record<string, unknown>): {
          requestAccessToken(opts: { prompt: string }): void;
        };
      };
    };
  };
}

export function getStoredClientId(
  storageKey = 'gdrive_client_id',
  fallbackClientId = '',
): string {
  if (typeof localStorage !== 'undefined') {
    const saved = localStorage.getItem(storageKey);
    if (saved && saved.trim()) {
      const trimmed = saved.trim();
      if (trimmed.includes('googleusercontent.com') || trimmed.startsWith('134399')) {
        return trimmed;
      }
      localStorage.removeItem(storageKey);
    }
  }
  return fallbackClientId;
}

export function isTokenExpired(
  expiresAtMs: number,
  bufferMs: number = TOKEN_SAFETY_BUFFER_MS,
): boolean {
  if (!expiresAtMs) return true;
  return Date.now() + bufferMs >= expiresAtMs;
}

export function requestGISToken(
  clientId: string,
  prompt: 'select_account' | '' = '',
  onSuccess: (tokenSession: ITokenSession) => void,
  onError: (errorMsg: string) => void,
): void {
  const scope =
    'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email';

  const describeFailure = (error: unknown, description?: unknown): string => {
    const details = [error, description]
      .filter((value) => value != null && String(value).trim())
      .map(String);
    return details.length > 0
      ? `GIS silent token request failed: ${details.join(' — ')}`
      : 'GIS silent token request did not return an access token.';
  };

  const win = window as GoogleAccountsWindow;

  const triggerAuth = () => {
    if (!win.google?.accounts?.oauth2) {
      onError('Google Identity Services SDK not available.');
      return;
    }

    try {
      const promptValue = prompt === 'select_account' ? 'select_account' : '';
      const client = win.google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope,
        prompt: promptValue,
        callback: async (response: {
          access_token?: string;
          error?: unknown;
          error_description?: unknown;
        }) => {
          if (response.access_token) {
            let email = '';
            try {
              const res = await fetch(
                'https://www.googleapis.com/oauth2/v3/userinfo',
                {
                  headers: { Authorization: `Bearer ${response.access_token}` },
                },
              );
              if (res.ok) {
                const data = (await res.json()) as { email?: string };
                email = data.email || '';
              }
            } catch (e) {
              console.warn('[client-sync] Email fetch notice:', e);
            }

            onSuccess({
              accessToken: response.access_token,
              expiresAtMs: Date.now() + 3600 * 1000,
              userEmail: email,
            });
          } else {
            onError(describeFailure(response.error, response.error_description));
          }
        },
        error_callback: (err: { type?: unknown; message?: unknown } | null) => {
          onError(describeFailure(err?.type, err?.message));
        },
      });

      client.requestAccessToken({ prompt: promptValue });
    } catch (e) {
      onError(e instanceof Error ? e.message : String(e));
    }
  };

  if (!win.google?.accounts?.oauth2) {
    const existingScript = document.getElementById('google-gis-script');
    if (existingScript) {
      existingScript.remove();
    }

    const script = document.createElement('script');
    script.id = 'google-gis-script';
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.onload = triggerAuth;
    script.onerror = () => {
      script.remove();
      onError('Failed to load Google OAuth SDK script.');
    };
    document.head.appendChild(script);
  } else {
    triggerAuth();
  }
}

export function requestGISSilentToken(
  clientId: string,
  onSuccess: (tokenSession: ITokenSession) => void,
  onError: (errorMsg: string) => void,
): void {
  return requestGISToken(clientId, '', onSuccess, onError);
}
