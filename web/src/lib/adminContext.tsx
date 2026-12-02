import { createContext, useContext, useState, type ReactNode } from 'react';
import { hasAdminSession, markAdminSession } from './api';

interface AdminContextValue {
  isAdmin: boolean;
  setAdmin: (active: boolean) => void;
}

const AdminContext = createContext<AdminContextValue | null>(null);

export function AdminProvider({ children }: { children: ReactNode }): JSX.Element {
  const [isAdmin, setIsAdmin] = useState(() => hasAdminSession());
  const setAdmin = (active: boolean): void => {
    markAdminSession(active);
    setIsAdmin(active);
  };
  return <AdminContext.Provider value={{ isAdmin, setAdmin }}>{children}</AdminContext.Provider>;
}

export function useAdmin(): AdminContextValue {
  const context = useContext(AdminContext);
  if (!context) throw new Error('useAdmin must be used inside AdminProvider');
  return context;
}
