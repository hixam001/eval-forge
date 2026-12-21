import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import type { PublicUser } from '../shared/domain.js';
import {
  canCreateWorkspace as roleCanCreateWorkspace,
  canLaunchRun as roleCanLaunchRun,
  canManageRoles as roleCanManageCatalog,
} from '../shared/roles.js';
import {
  AUTH_TOKEN_STORAGE_KEY,
  EvalForgeApiClient,
  getDefaultTokenStorage,
} from './api.js';
import type { LoginInput, RegisterInput, TokenStorage } from './api.js';

export type AuthStatus = 'loading' | 'authenticated' | 'unauthenticated';

export interface AuthSession {
  token: string;
  user: PublicUser;
}

export interface AuthContextValue {
  api: EvalForgeApiClient;
  user: PublicUser | null;
  token: string | null;
  status: AuthStatus;
  isAuthenticated: boolean;
  isAdmin: boolean;
  isViewer: boolean;
  canCreateWorkspace: boolean;
  canLaunchRun: boolean;
  canManageCatalog: boolean;
  login: (input: LoginInput) => Promise<PublicUser>;
  register: (input: RegisterInput) => Promise<PublicUser>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: ReactNode;
  api?: EvalForgeApiClient;
  storage?: TokenStorage | null;
  initialSession?: AuthSession | null;
}

export function AuthProvider({
  children,
  api: externalApi,
  storage,
  initialSession,
}: AuthProviderProps) {
  const resolvedStorage = useMemo(
    () => (storage === undefined ? getDefaultTokenStorage() : storage),
    [storage],
  );

  const initialToken =
    initialSession !== undefined
      ? (initialSession?.token ?? null)
      : (resolvedStorage?.getItem(AUTH_TOKEN_STORAGE_KEY) ?? null);

  const [token, setToken] = useState<string | null>(initialToken);
  const [user, setUser] = useState<PublicUser | null>(initialSession?.user ?? null);
  const [status, setStatus] = useState<AuthStatus>(() => {
    if (initialSession?.user && initialSession.token) {
      return 'authenticated';
    }
    if (initialToken) {
      return 'loading';
    }
    return 'unauthenticated';
  });

  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  const clearSession = useCallback(() => {
    tokenRef.current = null;
    resolvedStorage?.removeItem(AUTH_TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setStatus('unauthenticated');
  }, [resolvedStorage]);

  const api = useMemo(() => {
    const client = externalApi ?? new EvalForgeApiClient();
    client.setTokenGetter(() => tokenRef.current);
    client.setUnauthorizedHandler(clearSession);
    return client;
  }, [externalApi, clearSession]);

  useEffect(() => {
    api.setTokenGetter(() => tokenRef.current);
    api.setUnauthorizedHandler(clearSession);
  }, [api, clearSession]);

  useEffect(() => {
    if (initialSession?.user && initialSession.token) {
      resolvedStorage?.setItem(AUTH_TOKEN_STORAGE_KEY, initialSession.token);
      return;
    }
    if (!initialToken) {
      return;
    }

    let cancelled = false;
    setStatus('loading');
    api
      .getCurrentUser()
      .then((res) => {
        if (cancelled) return;
        setUser(res.user);
        setStatus('authenticated');
      })
      .catch(() => {
        if (cancelled) return;
        clearSession();
      });

    return () => {
      cancelled = true;
    };
  }, [api, clearSession, initialSession, initialToken, resolvedStorage]);

  const applySession = useCallback(
    (nextToken: string, nextUser: PublicUser) => {
      tokenRef.current = nextToken;
      resolvedStorage?.setItem(AUTH_TOKEN_STORAGE_KEY, nextToken);
      setToken(nextToken);
      setUser(nextUser);
      setStatus('authenticated');
    },
    [resolvedStorage],
  );

  const login = useCallback(
    async (input: LoginInput): Promise<PublicUser> => {
      const res = await api.login(input);
      applySession(res.token, res.user);
      return res.user;
    },
    [api, applySession],
  );

  const register = useCallback(
    async (input: RegisterInput): Promise<PublicUser> => {
      const res = await api.register(input);
      applySession(res.token, res.user);
      return res.user;
    },
    [api, applySession],
  );

  const value = useMemo<AuthContextValue>(() => {
    const role = user?.role;
    return {
      api,
      user,
      token,
      status,
      isAuthenticated: status === 'authenticated' && user !== null,
      isAdmin: role === 'admin',
      isViewer: role === 'viewer',
      canCreateWorkspace: role ? roleCanCreateWorkspace(role) : false,
      canLaunchRun: role ? roleCanLaunchRun(role) : false,
      canManageCatalog: role ? roleCanManageCatalog(role) : false,
      login,
      register,
      logout: clearSession,
    };
  }, [api, clearSession, login, register, status, token, user]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
