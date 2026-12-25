import type { EdgeInsets } from 'react-native-safe-area-context';
import { createRequiredContext } from '@/contexts/createRequiredContext';

export const [WindowInsetsProvider, useWindowInsets] = createRequiredContext<EdgeInsets>('WindowInsets');
