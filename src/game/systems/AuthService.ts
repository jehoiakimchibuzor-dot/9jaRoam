import {
  createUserWithEmailAndPassword,
  deleteUser,
  get,
  initFirebase,
  initRealtimeDatabase,
  ref,
  sendEmailVerification,
  sendPasswordResetEmail,
  set,
  signInWithEmailAndPassword,
  signInWithGoogle,
  signOut,
  waitForFirebaseUser
} from './firebase';
import { isPlayerAppearance, type PlayerAppearance } from '../entities/PlayerAppearance';
import { deleteCloudUserData } from './CloudProgressService';
import { bankBalanceKey, progressSaveKey } from './SaveKeys';
import { assessPassword, PASSWORD_REQUIREMENTS_MESSAGE } from './PasswordStrength';

export interface UserStats {
  cash: number;
  bank: number;
  missionsCompleted: number;
  playTimeMinutes: number;
}

export interface UserProfile {
  id: string;
  username: string;
  email?: string;
  isGuest: boolean;
  avatar: string;
  gender: 'male' | 'female';
  occupation: string;
  joinedAt: string;
  stats: UserStats;
  /** Advanced character creator look; keeps the full build across relaunches. */
  appearance?: PlayerAppearance;
  appearanceCustomized?: boolean;
}

const SESSION_KEY = '9ja_roam_session_v1';
const PERSONA_KEY = '9ja_roam_persona_seen';

function isValidUserProfile(value: unknown): value is UserProfile {
  if (!value || typeof value !== 'object') return false;
  const user = value as Partial<UserProfile>;
  return (
    typeof user.id === 'string' && user.id.length > 0 &&
    typeof user.username === 'string' &&
    typeof user.isGuest === 'boolean' &&
    typeof user.avatar === 'string' &&
    (user.gender === 'male' || user.gender === 'female') &&
    typeof user.occupation === 'string' &&
    Boolean(user.stats)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function limitedText(value: unknown, fallback: string, max = 48): string {
  if (typeof value !== 'string') return fallback;
  const text = value.trim();
  return text ? text.slice(0, max) : fallback;
}

function publicProfileData(user: UserProfile): Record<string, unknown> {
  return {
    username: user.username,
    avatar: user.avatar,
    gender: user.gender,
    occupation: user.occupation,
    joinedAt: user.joinedAt,
    appearance: user.appearance ?? null,
    appearanceCustomized: Boolean(user.appearanceCustomized),
    updatedAt: Date.now()
  };
}

function mergePublicProfile(value: unknown, fallback: UserProfile): UserProfile {
  if (!isRecord(value)) return fallback;
  const rawAppearance = value.appearance;
  return {
    ...fallback,
    username: limitedText(value.username, fallback.username, 32),
    avatar: limitedText(value.avatar, fallback.avatar, 48),
    gender: value.gender === 'male' || value.gender === 'female' ? value.gender : fallback.gender,
    occupation: limitedText(value.occupation, fallback.occupation, 48),
    joinedAt: typeof value.joinedAt === 'string' ? value.joinedAt.slice(0, 32) : fallback.joinedAt,
    appearance: isPlayerAppearance(rawAppearance) ? rawAppearance : fallback.appearance,
    appearanceCustomized:
      typeof value.appearanceCustomized === 'boolean'
        ? value.appearanceCustomized
        : fallback.appearanceCustomized
  };
}

export class AuthService {
  private static instance: AuthService;
  private currentUser: UserProfile | null = null;

  private constructor() {
    this.loadSession();
  }

  static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();
    }
    return AuthService.instance;
  }

  private loadSession(): void {
    try {
      const raw = localStorage.getItem(SESSION_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        this.currentUser = isValidUserProfile(parsed) ? parsed : null;
        if (!this.currentUser) localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      this.currentUser = null;
    }
  }

  private saveSession(): void {
    try {
      if (this.currentUser) {
        localStorage.setItem(SESSION_KEY, JSON.stringify(this.currentUser));
      } else {
        localStorage.removeItem(SESSION_KEY);
      }
    } catch {
      // Storage may be unavailable/full; the in-memory session still works.
    }
  }

  /** Returns a saved account without creating a throwaway guest. */
  getStoredUser(): UserProfile | null {
    if (!this.currentUser) this.loadSession();
    return this.currentUser && isValidUserProfile(this.currentUser) ? this.currentUser : null;
  }

  hasCompletedPersona(): boolean {
    try {
      return localStorage.getItem(PERSONA_KEY) === 'true';
    } catch {
      return false;
    }
  }

  markPersonaComplete(): void {
    try {
      localStorage.setItem(PERSONA_KEY, 'true');
    } catch {
      // Storage may be unavailable; the current session still continues.
    }
  }

  /**
   * Restore a cold-start session. Firebase auth comes back from IndexedDB
   * asynchronously, so wait for it before trusting a saved email account.
   */
  async restoreSession(): Promise<UserProfile | null> {
    const saved = this.getStoredUser();
    if (!saved) return null;

    this.currentUser = saved;
    if (saved.isGuest) {
      // Guest sessions persist on this device (local saves only, no cloud).
      return saved;
    }

    const state = await waitForFirebaseUser(3500);
    if (state.ready) {
      const signedInUid = state.user?.uid;
      if (typeof signedInUid !== 'string' || signedInUid !== saved.id) {
        localStorage.removeItem(SESSION_KEY);
        this.currentUser = null;
        return null;
      }
    }

    return saved;
  }

  private async savePublicProfile(user: UserProfile): Promise<void> {
    if (user.isGuest) return;
    try {
      const db = await initRealtimeDatabase();
      await set(ref(db, `profiles/${user.id}`), publicProfileData(user));
    } catch {
      // The local session still works when the profile cannot be synchronised.
    }
  }

  private async loadPublicProfile(uid: string, fallback: UserProfile): Promise<UserProfile> {
    try {
      const db = await initRealtimeDatabase();
      const snapshot = await get(ref(db, `profiles/${uid}`));
      const merged = mergePublicProfile(snapshot?.val?.(), fallback);
      this.currentUser = merged;
      this.saveSession();
      return merged;
    } catch {
      this.currentUser = fallback;
      this.saveSession();
      return fallback;
    }
  }

  getCurrentUser(): UserProfile {
    if (!this.currentUser || this.currentUser.isGuest) {
      throw new Error('An authenticated account is required.');
    }
    return this.currentUser;
  }

  /** Active session user including guests; null when signed out entirely. */
  getActiveUser(): UserProfile | null {
    if (!this.currentUser) this.loadSession();
    return this.currentUser && isValidUserProfile(this.currentUser) ? this.currentUser : null;
  }

  /** Start immediately as a guest on this device: local saves only, no
   *  cloud sync or multiplayer. The guest can sign in later from Settings. */
  continueAsGuest(): UserProfile {
    const existing = this.getStoredUser();
    if (existing?.isGuest) {
      this.currentUser = existing;
      this.markPersonaComplete();
      return existing;
    }
    const guest: UserProfile = {
      id: `guest-${Math.random().toString(36).slice(2, 10)}`,
      username: 'Guest Player',
      isGuest: true,
      avatar: 'street-rebel',
      gender: 'male',
      occupation: 'Hustler',
      joinedAt: new Date().toISOString(),
      stats: { cash: 250, bank: 2000, missionsCompleted: 0, playTimeMinutes: 0 }
    };
    this.currentUser = guest;
    this.saveSession();
    this.markPersonaComplete();
    return guest;
  }

  /* ── Firebase Authentication ───────────────────────────────── */

  async registerWithFirebase(
    email: string,
    password: string,
    username: string,
    avatar = 'street-rebel',
    gender: 'male' | 'female' = 'male',
    occupation = 'Hustler'
  ): Promise<{ success: boolean; error?: string; user?: UserProfile }> {
    if (!assessPassword(password).meetsRequirements) {
      return { success: false, error: PASSWORD_REQUIREMENTS_MESSAGE };
    }

    try {
      const auth = await initFirebase();
      const userCred = await createUserWithEmailAndPassword(auth, email, password);
      const firebaseUser = userCred.user;

      const newUser: UserProfile = {
        id: firebaseUser.uid,
        username: username.trim() || firebaseUser.email?.split('@')[0] || 'user',
        email: firebaseUser.email ?? undefined,
        isGuest: false,
        avatar,
        gender,
        occupation,
        joinedAt: new Date().toISOString(),
        stats: { cash: 250, bank: 3500, missionsCompleted: 0, playTimeMinutes: 0 },
      };

      this.currentUser = newUser;
      this.saveSession();
      await this.savePublicProfile(newUser);

      return { success: true, user: newUser };
    } catch (err: any) {
      return {
        success: false,
        error: err?.code === 'auth/email-already-in-use'
          ? 'An account with this email already exists.'
          : err?.message || 'Registration failed.',
      };
    }
  }

  async loginWithFirebase(
    email: string,
    password: string
  ): Promise<{ success: boolean; error?: string; user?: UserProfile }> {
    try {
      const auth = await initFirebase();
      const userCred = await signInWithEmailAndPassword(auth, email, password);
      const firebaseUser = userCred.user;

      const fallback: UserProfile = {
        id: firebaseUser.uid,
        username: firebaseUser.email?.split('@')[0] || 'user',
        email: firebaseUser.email ?? undefined,
        isGuest: false,
        avatar: 'street-rebel',
        gender: 'male',
        occupation: 'Hustler',
        joinedAt: new Date().toISOString(),
        stats: { cash: 250, bank: 3500, missionsCompleted: 0, playTimeMinutes: 0 },
      };

      const user = await this.loadPublicProfile(firebaseUser.uid, fallback);
      return { success: true, user };
    } catch (err: any) {
      return {
        success: false,
        error: err?.code === 'auth/user-not-found' || err?.code === 'auth/wrong-password'
          ? 'Invalid email or password.'
          : err?.message || 'Login failed.',
      };
    }
  }

  async signInWithGoogle(): Promise<{ success: boolean; error?: string; user?: UserProfile }> {
    try {
      const result = await signInWithGoogle();
      const firebaseUser = result.user;

      const fallback: UserProfile = {
        id: firebaseUser.uid,
        username: firebaseUser.displayName || firebaseUser.email?.split('@')[0] || 'user',
        email: firebaseUser.email ?? undefined,
        isGuest: false,
        avatar: 'street-rebel',
        gender: 'male',
        occupation: 'Hustler',
        joinedAt: new Date().toISOString(),
        stats: { cash: 250, bank: 3500, missionsCompleted: 0, playTimeMinutes: 0 },
      };

      const user = await this.loadPublicProfile(firebaseUser.uid, fallback);
      return { success: true, user };
    } catch (err: any) {
      if (/not implemented/i.test(String(err?.message ?? ''))) {
        return {
          success: false,
          error:
            'Google sign-in is not configured in this Android build. Add android/app/google-services.json and rebuild, or use email and password.'
        };
      }
      return {
        success: false,
        error: err?.code === 'auth/popup-closed-by-user'
          ? 'Sign-in was cancelled.'
          : err?.message || 'Google sign-in failed.',
      };
    }
  }

  async logoutFirebase(): Promise<void> {
    try {
      const auth = await initFirebase();
      await signOut(auth);
    } catch {
      // ignore sign-out errors
    }
    this.currentUser = null;
    localStorage.removeItem(SESSION_KEY);
  }

  /* ─────────────────────────────────────────────────────────── */

  logout(): void {
    this.currentUser = null;
    localStorage.removeItem(SESSION_KEY);
  }

  async sendPasswordReset(email: string): Promise<{ success: boolean; error?: string }> {
    const clean = email.trim();
    if (!clean) return { success: false, error: 'Enter your email first.' };
    try {
      const auth = await initFirebase();
      await sendPasswordResetEmail(auth, clean);
      return { success: true };
    } catch (err: any) {
      return {
        success: false,
        error: err?.code === 'auth/user-not-found'
          ? 'No account exists for that email.'
          : err?.message || 'Could not send the reset email.'
      };
    }
  }

  async sendVerificationEmail(): Promise<{ success: boolean; error?: string }> {
    try {
      const auth = await initFirebase();
      const firebaseUser = auth.currentUser;
      if (!firebaseUser || firebaseUser.isAnonymous) {
        return { success: false, error: 'Sign in with an email account first.' };
      }
      if (firebaseUser.emailVerified) return { success: true };
      await sendEmailVerification(firebaseUser);
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err?.message || 'Could not send the verification email.' };
    }
  }

  async deleteAccount(): Promise<{ success: boolean; error?: string }> {
    try {
      const auth = await initFirebase();
      const firebaseUser = auth.currentUser;
      if (!firebaseUser || firebaseUser.isAnonymous) {
        return { success: false, error: 'Sign in with an account before deleting it.' };
      }
      const uid: string = firebaseUser.uid;
      try {
        await deleteCloudUserData(uid);
      } catch {
        // Still remove the auth account if database cleanup fails; the rules
        // restrict those nodes to this uid, so a retry can clean leftovers.
      }
      await deleteUser(firebaseUser);
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(progressSaveKey(uid));
      localStorage.removeItem(bankBalanceKey(uid));
      this.currentUser = null;
      return { success: true };
    } catch (err: any) {
      if (err?.code === 'auth/requires-recent-login') {
        return { success: false, error: 'Sign in again, then delete the account.' };
      }
      return { success: false, error: err?.message || 'Account deletion failed.' };
    }
  }

  updateCharacter(
    updates: Partial<Pick<UserProfile, 'username' | 'avatar' | 'gender' | 'occupation'>>
  ): UserProfile {
    if (!this.currentUser) {
      throw new Error('An authenticated account is required.');
    }

    this.currentUser = { ...this.currentUser, ...updates };
    this.saveSession();
    void this.savePublicProfile(this.currentUser);
    return this.currentUser;
  }

  updateAppearance(appearance?: PlayerAppearance): UserProfile {
    if (!this.currentUser) {
      throw new Error('An authenticated account is required.');
    }

    this.currentUser = {
      ...this.currentUser,
      appearance,
      appearanceCustomized: Boolean(appearance)
    };
    this.saveSession();
    void this.savePublicProfile(this.currentUser);
    return this.currentUser;
  }

  updateUserStats(stats: Partial<UserStats>): void {
    if (!this.currentUser) return;
    this.currentUser.stats = {
      ...this.currentUser.stats,
      ...stats
    };
    this.saveSession();
    void this.savePublicProfile(this.currentUser);
  }

}
