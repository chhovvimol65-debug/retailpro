import { describe, expect, it } from 'vitest';
import {
  formatSupabaseAuthError,
  parseAuthRedirectUrl,
} from '@/src/modules/auth/recovery-url';

describe('RetailPro Password Recovery URL & Error Formatting', () => {
  it('detects implicit recovery fragments before Supabase clears window.location.hash', () => {
    const parsed = parseAuthRedirectUrl(
      'https://ais-dev.example.run.app/#access_token=abc&expires_in=3600&refresh_token=def&token_type=bearer&type=recovery',
    );
    expect(parsed.isRecovery).toBe(true);
    expect(parsed.tokenHash).toBeNull();
    expect(parsed.errorCode).toBeNull();
    expect(parsed.hasUrlAuthParams).toBe(true);
  });

  it('detects token_hash recovery links from custom email templates', () => {
    const parsed = parseAuthRedirectUrl(
      'https://ais-pre.example.run.app/?token_hash=pkce_hash_123&type=recovery',
    );
    expect(parsed.isRecovery).toBe(true);
    expect(parsed.tokenHash).toBe('pkce_hash_123');
    expect(parsed.hasUrlAuthParams).toBe(true);
  });

  it('extracts expired or invalid recovery link errors from hash or search params', () => {
    const parsed = parseAuthRedirectUrl(
      'https://ais-dev.example.run.app/#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired',
    );
    expect(parsed.isRecovery).toBe(false);
    expect(parsed.errorCode).toBe('otp_expired');
    expect(parsed.errorDescription).toBe('Email link is invalid or has expired');

    const kmError = formatSupabaseAuthError(
      parsed.errorDescription!,
      'km',
      parsed.errorCode,
    );
    expect(kmError).toContain('ផុតកំណត់');
  });

  it('formats Supabase rate limit and missing session errors cleanly in Khmer and English', () => {
    expect(
      formatSupabaseAuthError('Email rate limit exceeded', 'km'),
    ).toContain('Free SMTP');
    expect(
      formatSupabaseAuthError('Auth session missing!', 'en'),
    ).toContain('missing or expired');
    expect(
      formatSupabaseAuthError('New password should be different from the old password', 'km'),
    ).toContain('ខុសពីពាក្យសម្ងាត់ចាស់');
  });
});
