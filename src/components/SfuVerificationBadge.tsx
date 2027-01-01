import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { StyleSheet, Text, View } from 'react-native';

type Props = { verified: boolean; compact?: boolean };

export function SfuVerificationBadge({ verified, compact = false }: Props) {
  const label = verified ? 'SFU email verified' : 'SFU email not verified';
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label} style={styles.badge}>
      {verified && <MaterialIcons name="verified" size={compact ? 18 : 20} color="#1764AD" accessible={false} />}
      {(!compact || !verified) && (
        <Text style={[styles.label, verified && styles.verified]}>{verified ? 'SFU verified' : 'SFU email not verified'}</Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: { flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0, maxWidth: '100%' },
  label: { color: '#635C5C', fontSize: 13, fontWeight: '600', flexShrink: 1 },
  verified: { color: '#155996' },
});
