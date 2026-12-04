import React, { createContext, useContext, useMemo, type ReactNode } from 'react';

export type ThemeMode = 'light' | 'dark';

export interface ThemePalette {
  background: string;
  surface: string;
  text: string;
  muted: string;
  border: string;
  controlBorder: string;
  accent: string;
  onAccent: string;
  danger: string;
  onDanger: string;
  success: string;
  onSurface: string;
  onSurfaceVariant: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  outline: string;
  outlineVariant: string;
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  inverseSurface: string;
  inverseOnSurface: string;
  inversePrimary: string;
  liveContainer: string;
  onLiveContainer: string;
}

export const lightPalette: ThemePalette = {
  background: '#F9F9F9',
  surface: '#EEEEEE',
  text: '#1B1B1B',
  muted: '#474747',
  border: '#C6C6C6',
  controlBorder: '#777777',
  accent: '#000000',
  onAccent: '#E2E2E2',
  danger: '#BA1A1A',
  onDanger: '#FFFFFF',
  success: '#15803d',
  onSurface: '#1B1B1B',
  onSurfaceVariant: '#474747',
  surfaceContainerLow: '#F3F3F3',
  surfaceContainer: '#EEEEEE',
  surfaceContainerHigh: '#E8E8E8',
  surfaceContainerHighest: '#E2E2E2',
  outline: '#777777',
  outlineVariant: '#C6C6C6',
  primary: '#000000',
  onPrimary: '#E2E2E2',
  primaryContainer: '#3B3B3B',
  onPrimaryContainer: '#FFFFFF',
  secondary: '#5E5E5E',
  onSecondary: '#FFFFFF',
  secondaryContainer: '#D4D4D4',
  onSecondaryContainer: '#1B1B1B',
  tertiaryContainer: '#747474',
  onTertiaryContainer: '#FFFFFF',
  error: '#BA1A1A',
  onError: '#FFFFFF',
  errorContainer: '#FFDAD6',
  onErrorContainer: '#410002',
  inverseSurface: '#303030',
  inverseOnSurface: '#F1F1F1',
  inversePrimary: '#C6C6C6',
  liveContainer: '#FDEEF0',
  onLiveContainer: '#B53944',
};

export const darkPalette: ThemePalette = {
  background: '#131313',
  surface: '#1F1F1F',
  text: '#E2E2E2',
  muted: '#C6C6C6',
  border: '#474747',
  controlBorder: '#919191',
  accent: '#FFFFFF',
  onAccent: '#1B1B1B',
  danger: '#FFB4AB',
  onDanger: '#690005',
  success: '#B7DDB4',
  onSurface: '#E2E2E2',
  onSurfaceVariant: '#C6C6C6',
  surfaceContainerLow: '#1B1B1B',
  surfaceContainer: '#1F1F1F',
  surfaceContainerHigh: '#2A2A2A',
  surfaceContainerHighest: '#353535',
  outline: '#919191',
  outlineVariant: '#474747',
  primary: '#FFFFFF',
  onPrimary: '#1B1B1B',
  primaryContainer: '#D4D4D4',
  onPrimaryContainer: '#000000',
  secondary: '#C6C6C6',
  onSecondary: '#1B1B1B',
  secondaryContainer: '#474747',
  onSecondaryContainer: '#E2E2E2',
  tertiaryContainer: '#919191',
  onTertiaryContainer: '#000000',
  error: '#FFB4AB',
  onError: '#690005',
  errorContainer: '#93000A',
  onErrorContainer: '#FFDAD6',
  inverseSurface: '#E2E2E2',
  inverseOnSurface: '#303030',
  inversePrimary: '#5E5E5E',
  liveContainer: '#451622',
  onLiveContainer: '#FFB1BA',
};

export const palettes: Record<ThemeMode, ThemePalette> = {
  light: lightPalette,
  dark: darkPalette,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
  xxxl: 32,
} as const;

export const typography = {
  recordingEmptyHeading: {
    fontSize: 21,
    lineHeight: 28,
    fontWeight: '500' as const,
  },
  title: {
    fontSize: 24,
    lineHeight: 32,
    fontWeight: '700' as const,
  },
  heading: {
    fontSize: 18,
    lineHeight: 26,
    fontWeight: '600' as const,
  },
  body: {
    fontSize: 15,
    lineHeight: 22,
    fontWeight: '400' as const,
  },
  caption: {
    fontSize: 12,
    lineHeight: 18,
    fontWeight: '400' as const,
  },
  dayLabel: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '400' as const,
  },
} as const;

export interface ThemeContextValue {
  mode: ThemeMode;
  palette: ThemePalette;
  spacing: typeof spacing;
  typography: typeof typography;
}

const ThemeContext = createContext<ThemeContextValue>({
  mode: 'light',
  palette: lightPalette,
  spacing,
  typography,
});

export interface ThemeProviderProps {
  mode?: ThemeMode;
  children: ReactNode;
}

export function ThemeProvider({ mode = 'light', children }: ThemeProviderProps) {
  const value = useMemo<ThemeContextValue>(
    () => ({
      mode,
      palette: palettes[mode] ?? lightPalette,
      spacing,
      typography,
    }),
    [mode]
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext);
}
