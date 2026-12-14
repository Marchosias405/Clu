import { NavigationContext } from '@react-navigation/native';
import { useContext, useEffect, useState } from 'react';
import { Animated, AppState, Easing, Platform } from 'react-native';
import { useMotionAllowed } from '@/lib/motionPreference';

/** Decorative motion only plays while the user can see it and allows animation. */
export function useVisibleMotion() {
  const allowed = useMotionAllowed();
  const navigation = useContext(NavigationContext);
  const [focused, setFocused] = useState(() => navigation?.isFocused() ?? true);
  const [foreground, setForeground] = useState(AppState.currentState === 'active');

  useEffect(() => {
    const updateFocus = () => setFocused(navigation?.isFocused() ?? true);
    updateFocus();
    const focus = navigation?.addListener('focus', updateFocus);
    const blur = navigation?.addListener('blur', updateFocus);
    return () => { focus?.(); blur?.(); };
  }, [navigation]);

  useEffect(() => {
    const state = AppState.addEventListener('change', value => setForeground(value === 'active'));
    const blur = Platform.OS === 'android' ? AppState.addEventListener('blur', () => setForeground(false)) : undefined;
    const focus = Platform.OS === 'android' ? AppState.addEventListener('focus', () => setForeground(AppState.currentState === 'active')) : undefined;
    return () => { state.remove(); blur?.remove(); focus?.remove(); };
  }, []);

  return allowed && focused && foreground;
}

export function useVisibleAnimationPhase(duration: number) {
  const visible = useVisibleMotion();
  const [phase] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!visible) {
      phase.stopAnimation();
      phase.setValue(0.5);
      return;
    }
    phase.setValue(0);
    const loop = Animated.loop(Animated.timing(phase, {
      toValue: 1, duration, easing: Easing.linear,
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    }));
    loop.start();
    return () => { loop.stop(); phase.stopAnimation(); phase.setValue(0.5); };
  }, [visible, duration, phase]);

  return phase;
}
