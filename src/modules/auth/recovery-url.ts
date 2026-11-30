import type { Locale } from '@/src/types/domain';

export interface ParsedAuthRedirect {
  isRecovery: boolean;
  tokenHash: string | null;
  code: string | null;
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
    const code = searchParams.get('code');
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
      code: code && code.trim().length > 0 ? code.trim() : null,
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
      code: null,
      errorCode: null,
      errorDescription: null,
      hasUrlAuthParams: false,
    };
  }
}

export function resolveSafeRedirectUrl(
  headers: Record<string, string | string[] | undefined>,
  requestedRedirectTo?: string,
  fallbackProtocol?: string,
): string | undefined {
  const rawForwardedHost = headers['x-forwarded-host'];
  const rawHost = headers.host;
  const hostCandidate =
    (Array.isArray(rawForwardedHost) ? rawForwardedHost[0] : rawForwardedHost) ||
    (Array.isArray(rawHost) ? rawHost[0] : rawHost) ||
    '';
  const normalizedHost = hostCandidate.split(',')[0]?.trim().toLowerCase() ?? '';

  if (requestedRedirectTo && requestedRedirectTo.trim().length > 0) {
    try {
      const parsed = new URL(requestedRedirectTo.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return undefined;
      }
      if (normalizedHost && parsed.host.toLowerCase() !== normalizedHost) {
        return undefined;
      }
      return parsed.origin;
    } catch {
      return undefined;
    }
  }

  if (!normalizedHost) {
    return undefined;
  }

  const rawForwardedProto = headers['x-forwarded-proto'];
  const protoCandidate =
    (Array.isArray(rawForwardedProto) ? rawForwardedProto[0] : rawForwardedProto) ||
    fallbackProtocol ||
    (normalizedHost.startsWith('localhost') || normalizedHost.startsWith('127.0.0.1')
      ? 'http'
      : 'https');
  const normalizedProto = protoCandidate.split(',')[0]?.trim().toLowerCase();
  const safeProto = normalizedProto === 'http' || normalizedProto === 'https' ? normalizedProto : 'https';

  return `${safeProto}://${normalizedHost}`;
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
    (lower.includes('invalid') && lower.includes('link')) ||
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
      ? 'អ្នកបានស្នើសុំផ្ញើអ៊ីមែលច្រើនដងពេកក្នុងរយៈពេលខ្លី (Supabase Free SMTP មានកម្រិតប្រហែល 2–4 អ៊ីមែល/ម៉ោង)។ សូមរង់ចាំបន្តិច ឬទាក់ទង Admin ដើម្បីកំណត់ពាក្យសម្ងាត់ជំនួស។'
      : 'Email rate limit reached (Supabase built-in SMTP allows only a few emails per hour). Please wait or ask an Admin to reset your password.';
  }

  if (
    lower.includes('redirect') &&
    (lower.includes('not allowed') || lower.includes('invalid') || lower.includes('url'))
  ) {
    return locale === 'km'
      ? 'តំណភ្ជាប់ Redirect URL មិនទាន់ត្រូវបានអនុញ្ញាតក្នុង Supabase ទេ។ សូមបន្ថែម Domain របស់អ្នកទៅក្នុង Supabase Authentication → URL Configuration → Redirect URLs។'
      : 'Redirect URL is not allowed in Supabase. Add your deployment URL to Supabase Authentication → URL Configuration → Redirect URLs.';
  }

  if (
    lower.includes('error sending recovery email') ||
    lower.includes('smtp') ||
    lower.includes('email_address_not_authorized')
  ) {
    return locale === 'km'
      ? 'មិនអាចផ្ញើអ៊ីមែលស្តារពាក្យសម្ងាត់តាម Supabase SMTP បានទេ។ សូមពិនិត្យការកំណត់ SMTP/Redirect URLs ក្នុង Supabase ឬស្នើ Admin កំណត់ជំនួស។'
      : 'Unable to send recovery email via Supabase SMTP. Please verify Supabase SMTP/Redirect URLs or ask an Admin to reset the password.';
  }

  if (lower.includes('same_password') || lower.includes('different from the old password')) {
    return locale === 'km'
      ? 'ពាក្យសម្ងាត់ថ្មីត្រូវតែខុសពីពាក្យសម្ងាត់ចាស់របស់អ្នក។'
      : 'Your new password must be different from your previous password.';
  }

  if (lower.includes('weak_password') || lower.includes('password should be at least')) {
    return locale === 'km'
      ? 'ពាក្យសម្ងាត់ថ្មីមិនទាន់រឹងមាំគ្រប់គ្រាន់តាមគោលការណ៍ Supabase ទេ (សូមប្រើអក្សរធំ អក្សរតូច និងលេខយ៉ាងតិច ៨ តួ)។'
      : 'New password does not meet Supabase password strength requirements.';
  }

  if (lower.includes('auth session missing') || lower.includes('session_not_found')) {
    return locale === 'km'
      ? 'វគ្គកំណត់ពាក្យសម្ងាត់ឡើងវិញមិនមាន ឬបានផុតកំណត់។ សូមចុច «ភ្លេចពាក្យសម្ងាត់?» ដើម្បីស្នើសុំតំណភ្ជាប់ថ្មី។'
      : 'Your password recovery session is missing or expired. Please request a new reset link.';
  }

  return rawMessage;
}
