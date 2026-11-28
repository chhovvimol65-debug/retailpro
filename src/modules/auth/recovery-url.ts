import type { Locale } from '@/src/types/domain';

export interface ParsedAuthRedirect {
  isRecovery: boolean;
  tokenHash: string | null;
  errorCode: string | null;
  errorDescription: string | null;
  hasUrlAuthParams: boolean;
}

export function parseAuthRedirectUrl(href: string): ParsedAuthRedirect {
  try {
    const url = new URL(href);
    const searchParams = url.searchParams;
    const rawHash = url.hash.startsWith('#') ? url.hash.slice(1) : url.hash;
    const hashParams = new URLSearchParams(rawHash);

    const searchType = searchParams.get('type');
    const hashType = hashParams.get('type');
    const isRecovery = searchType === 'recovery' || hashType === 'recovery';

    const tokenHash = searchParams.get('token_hash') ?? hashParams.get('token_hash');
    const errorCode =
      searchParams.get('error_code') ??
      hashParams.get('error_code') ??
      searchParams.get('error') ??
      hashParams.get('error');
    const errorDescription =
      searchParams.get('error_description') ?? hashParams.get('error_description');

    const hasUrlAuthParams = Boolean(
      isRecovery ||
        tokenHash ||
        errorCode ||
        errorDescription ||
        searchParams.has('code') ||
        hashParams.has('access_token'),
    );

    return {
      isRecovery,
      tokenHash: tokenHash && tokenHash.trim().length > 0 ? tokenHash.trim() : null,
      errorCode: errorCode && errorCode.trim().length > 0 ? errorCode.trim() : null,
      errorDescription:
        errorDescription && errorDescription.trim().length > 0
          ? errorDescription.trim()
          : null,
      hasUrlAuthParams,
    };
  } catch {
    return {
      isRecovery: false,
      tokenHash: null,
      errorCode: null,
      errorDescription: null,
      hasUrlAuthParams: false,
    };
  }
}

export function formatSupabaseAuthError(
  rawMessage: string,
  locale: Locale,
  errorCode?: string | null,
): string {
  const lower = `${errorCode ?? ''} ${rawMessage}`.toLowerCase();

  if (
    lower.includes('otp_expired') ||
    lower.includes('expired') ||
    lower.includes('invalid') && lower.includes('link') ||
    lower.includes('access_denied')
  ) {
    return locale === 'km'
      ? 'តំណភ្ជាប់កំណត់ពាក្យសម្ងាត់ឡើងវិញបានផុតកំណត់ ឬមិនត្រឹមត្រូវ។ សូមស្នើសុំតំណភ្ជាប់ថ្មីម្តងទៀត។'
      : 'This password reset link is invalid or has expired. Please request a new reset link.';
  }

  if (
    lower.includes('rate limit') ||
    lower.includes('over_email_send_rate_limit') ||
    lower.includes('security purposes, you can only request this after')
  ) {
    return locale === 'km'
      ? 'អ្នកបានស្នើសុំផ្ញើអ៊ីមែលច្រើនដងពេកក្នុងរយៈពេលខ្លី (Supabase Free SMTP មានកម្រិតប្រហែល 2–4 អ៊ីមែល/ម៉ោង)។ សូមរង់ចាំបន្តិច រួចសាកល្បងម្តងទៀត។'
      : 'Email rate limit reached (Supabase built-in SMTP allows only a few emails per hour). Please wait and try again.';
  }

  if (lower.includes('same_password') || lower.includes('different from the old password')) {
    return locale === 'km'
      ? 'ពាក្យសម្ងាត់ថ្មីត្រូវតែខុសពីពាក្យសម្ងាត់ចាស់របស់អ្នក។'
      : 'Your new password must be different from your previous password.';
  }

  if (lower.includes('auth session missing') || lower.includes('session_not_found')) {
    return locale === 'km'
      ? 'វគ្គកំណត់ពាក្យសម្ងាត់ឡើងវិញមិនមាន ឬបានផុតកំណត់។ សូមចុច «ភ្លេចពាក្យសម្ងាត់?» ដើម្បីស្នើសុំតំណភ្ជាប់ថ្មី។'
      : 'Your password recovery session is missing or expired. Please request a new reset link.';
  }

  return rawMessage;
}
