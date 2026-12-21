import { StatusBar } from 'expo-status-bar';
import { ActivityIndicator, Text, View } from 'react-native';
import { colors } from './src/presentation/components/ui';
import { DriverScreen } from './src/presentation/driver-screen';
import { useContainer } from './src/presentation/hooks/use-driver-app';

export default function App() {
  const { container, error } = useContainer();
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <StatusBar style="light" />
      {container ? (
        <DriverScreen container={container} />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          {error ? (
            <Text style={{ color: colors.red, padding: 24 }}>No se pudo inicializar el almacenamiento local: {error}</Text>
          ) : (
            <ActivityIndicator color={colors.sky} />
          )}
        </View>
      )}
    </View>
  );
}
