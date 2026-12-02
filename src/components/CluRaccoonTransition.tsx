import { Animated, StyleSheet, View } from 'react-native';

const reader = require('../assets/images/clu-raccoon.png');

/** A quiet reading motion driven by the surrounding loading state's lifecycle. */
export function CluRaccoonTransition({ phase, size = 120 }: {
  phase: Animated.Value;
  size?: number;
}) {
  const lift = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: [-size * 0.024, 0, -size * 0.024] });
  const tilt = phase.interpolate({ inputRange: [0, 0.5, 1], outputRange: ['-2.5deg', '0deg', '-2.5deg'] });

  return (
    <View accessible={false} aria-hidden importantForAccessibility="no-hide-descendants"
      pointerEvents="none" style={[styles.frame, { width: size, height: size }]}>
      <Animated.Image accessible={false} source={reader} resizeMode="contain" fadeDuration={0}
        style={[styles.reader, { transform: [{ translateY: lift }, { rotate: tilt }] }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { alignItems: 'center', justifyContent: 'center' },
  reader: { width: '100%', height: '100%' },
});
