import React from 'react';
import { StyleSheet, View } from 'react-native';

export default function ReferralGlass({ children }: React.PropsWithChildren) {
  return <View style={styles.card}>{children}</View>;
}

const styles = StyleSheet.create({
  card: { backgroundColor: '#F9EEF0', borderRadius: 20, borderWidth: 1,
    borderTopColor: '#FFF9FA', borderColor: '#E7C9CE', padding: 17 },
});
