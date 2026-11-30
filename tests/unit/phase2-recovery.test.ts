import { describe, expect, it } from 'vitest';
import {
  formatSupabaseAuthError,
  parseAuthRedirectUrl,
  resolveSafeRedirectUrl,
} from '@/src/modules/auth/recovery-url';
import { mapSupabasePasswordResetError } from '@/src/modules/auth/routes';

describe('RetailPro Password Recovery URL & Error Formatting', () => {
  it('detects implicit recovery fragments before Supabase clears window.location.hash', () => {
    const parsed = parseAuthRedirectUrl(
      'https://ais-dev.example.run.app/#access_token=abc&expires_in=3600&refresh_token=def&token_type=bearer&type=recovery',
    );
    expect(parsed.isRecovery).toBe(true);
    expect(parsed.tokenHash).toBeNull();
    expect(parsed.code).toBeNull();
    expect(parsed.errorCode).toBeNull();
    expect(parsed.hasUrlAuthParams).toBe(true);
  });

  it('detects token_hash and PKCE code recovery links', () => {
    const tokenHashParsed = parseAuthRedirectUrl(
      'https://ais-pre.example.run.app/?token_hash=pkce_hash_123&type=recovery',
    );
    expect(tokenHashParsed.isRecovery).toBe(true);
    expect(tokenHashParsed.tokenHash).toBe('pkce_hash_123');
    expect(tokenHashParsed.hasUrlAuthParams).toBe(true);

    const codeParsed = parseAuthRedirectUrl(
      'https://retailpro-app.vercel.app/?code=auth-code-999&type=recovery',
    );
    expect(codeParsed.isRecovery).toBe(true);
    expect(codeParsed.code).toBe('auth-code-999');
    expect(codeParsed.hasUrlAuthParams).toBe(true);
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

  it('formats Supabase rate limit, redirect URL, SMTP, and weak password errors cleanly in Khmer and English', () => {
    expect(
      formatSupabaseAuthError('Email rate limit exceeded', 'km'),
    ).toContain('Free SMTP');
    expect(
      formatSupabaseAuthError('Auth session missing!', 'en'),
    ).toContain('missing or expired');
    expect(
      formatSupabaseAuthError('New password should be different from the old password', 'km'),
    ).toContain('ខុសពីពាក្យសម្ងាត់ចាស់');
    expect(
      formatSupabaseAuthError('Redirect URL is not allowed', 'km'),
    ).toContain('Redirect URLs');
    expect(
      formatSupabaseAuthError('Error sending recovery email', 'en'),
    ).toContain('SMTP');
    expect(
      formatSupabaseAuthError('Password should be at least 8 characters', 'km', 'weak_password'),
    ).toContain('៨ តួ');
  });

  it('validates Vercel x-forwarded-host redirect origins and blocks cross-origin redirects', () => {
    expect(
      resolveSafeRedirectUrl(
        {
          'x-forwarded-host': 'RetailPro-App.vercel.app',
          'x-forwarded-proto': 'https',
        },
        'https://retailpro-app.vercel.app/login',
      ),
    ).toBe('https://retailpro-app.vercel.app');

    expect(
      resolveSafeRedirectUrl(
        {
          'x-forwarded-host': 'retailpro-app.vercel.app',
          'x-forwarded-proto': 'https',
        },
        'https://evil-phishing.example.com',
      ),
    ).toBeUndefined();

    expect(
      resolveSafeRedirectUrl({
        'x-forwarded-host': 'retailpro-app.vercel.app, internal-proxy',
        'x-forwarded-proto': 'https, http',
      }),
    ).toBe('https://retailpro-app.vercel.app');
  });

  it('maps Supabase resetPasswordForEmail errors to structured non-silent AppErrors', () => {
    const rateLimited = mapSupabasePasswordResetError({
      status: 429,
      code: 'over_email_send_rate_limit',
      message: 'For security purposes, you can only request this after 60 seconds.',
    });
    expect(rateLimited.code).toBe('RATE_LIMITED');
    expect(rateLimited.httpStatus).toBe(429);

    const redirectDenied = mapSupabasePasswordResetError({
      status: 400,
      message: 'Redirect URL is not allowed',
    });
    expect(redirectDenied.code).toBe('VALIDATION_FAILED');
    expect(redirectDenied.httpStatus).toBe(400);

    const smtpError = mapSupabasePasswordResetError({
      status: 500,
      message: 'Error sending recovery email',
    });
    expect(smtpError.code).toBe('CONFIG_MISSING');
    expect(smtpError.httpStatus).toBe(503);
  });
});
