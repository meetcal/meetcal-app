import { View, ViewProps } from 'react-native';
import { useAppColors } from '@/hooks/useAppColors';

export function ThemedView(props: ViewProps) {
  const colors = useAppColors();

  return (
    <View
      {...props}
      style={[
        { backgroundColor: colors.background },
        props.style,
      ]}
    />
  );
}
