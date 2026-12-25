import { useMemo } from 'react';
import { useColorScheme } from 'react-native';
import { createRequiredContext } from '@/contexts/createRequiredContext';

type ThemeType = 'light' | 'dark';

type ThemeContextType = {
  currentTheme: ThemeType;
};

const [ThemeContextProvider, useTheme] = createRequiredContext<ThemeContextType>('Theme');

export { useTheme };

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const colorScheme = useColorScheme();
  const currentTheme: ThemeType = colorScheme === 'dark' ? 'dark' : 'light';

  const value = useMemo(() => ({ currentTheme }), [currentTheme]);

  return (
    <ThemeContextProvider value={value}>
      {children}
    </ThemeContextProvider>
  );
}
