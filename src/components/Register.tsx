import { useState } from 'react';
import { startRegistration } from '@simplewebauthn/browser';
import type { PublicKeyCredentialCreationOptionsJSON } from '@simplewebauthn/types';

export function Register() {
  const [username, setUsername] = useState('');
  const [message, setMessage] = useState('');
  const [isLoading, setIsLoading] = useState(false);

  const handleRegister = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isLoading) return;
    setMessage('');

    const trimmed = username.trim();
    if (!trimmed) {
      setMessage('Please enter a username.');
      return;
    }

    setIsLoading(true);
    try {
      // 1. Get registration options from the server
      const optionsRes = await fetch('/api/register/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: trimmed }),
      });

      let options: PublicKeyCredentialCreationOptionsJSON & { error?: string; userId?: string };
      try {
        options = await optionsRes.json();
      } catch {
        throw new Error(`Server error during registration start (HTTP ${optionsRes.status}). Please try again.`);
      }
      if (options.error) {
        throw new Error(options.error);
      }

      // 2. Pass options to the browser to create a new credential
      const attestation = await startRegistration(options);

      // 3. Send the attestation response back to the server to verify and save
      if (!options.userId) {
        throw new Error('User ID not found. Please try again.');
      }

      const verificationRes = await fetch('/api/register/finish', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          response: attestation,
          userId: options.userId,
        }),
      });

      let verification: { verified: boolean; error?: string };
      try {
        verification = await verificationRes.json();
      } catch {
        throw new Error(`Server error during registration finish (HTTP ${verificationRes.status}). Please try again.`);
      }
      if (verification.verified) {
        setMessage(`Success! Registered ${trimmed}. You can now log in.`);
      } else {
        throw new Error(verification.error || 'Registration failed.');
      }
    } catch (error) {
      setMessage((error as Error).message);
      console.error(error);
    } finally {
      setIsLoading(false);
    }
  };

  return (
    <div className="p-4 border rounded-md shadow-sm">
      <h2 className="text-2xl font-bold mb-4">Register New User</h2>
      <form onSubmit={handleRegister}>
        <div className="mb-4">
          <label htmlFor="username" className="block text-sm font-medium text-gray-700">Username</label>
          <input
            id="username"
            type="text"
            value={username}
            disabled={isLoading}
            onChange={(e) => setUsername(e.target.value)}
            className="mt-1 block w-full px-3 py-2 border border-gray-300 rounded-md shadow-sm focus:outline-none focus:ring-indigo-500 focus:border-indigo-500 sm:text-sm disabled:bg-gray-100 disabled:cursor-not-allowed"
            autoComplete="username webauthn"
          />
        </div>
        <button
          type="submit"
          disabled={isLoading || !username.trim()}
          className="w-full flex items-center justify-center gap-2 py-2 px-4 border border-transparent rounded-md shadow-sm text-sm font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:bg-indigo-400 disabled:cursor-not-allowed focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-indigo-500"
        >
          {isLoading && (
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-white border-t-transparent" />
          )}
          {isLoading ? 'Registering...' : 'Register with Passkey'}
        </button>
      </form>
      {message && (
        <p className={`mt-4 text-sm ${message.startsWith('Success!') ? 'text-green-600' : 'text-red-600'}`}>
          {message}
        </p>
      )}
    </div>
  );
}
