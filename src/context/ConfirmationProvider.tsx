import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useMotionAllowed } from '@/lib/motionPreference';

type Action = { text: string; style?: 'default' | 'destructive'; onPress: () => void };
type Prompt = { owner: symbol; title: string; details: string; cancel: string; action: Action };
const ConfirmationContext = createContext<{
  open: (next: Prompt) => void;
  dismiss: (owner: symbol) => void;
} | null>(null);

export function useConfirmation() {
  const context = useContext(ConfirmationContext);
  const owner = useRef(Symbol()).current;
  if (!context) throw new Error('useConfirmation requires ConfirmationProvider');
  const { open, dismiss } = context;
  // Discard callbacks and private text when the originating screen loses focus.
  useFocusEffect(useCallback(() => () => dismiss(owner), [dismiss, owner]));
  return useCallback((title: string, details: string, cancel: string, action: Action) => {
    open({ owner, title, details, cancel, action });
  }, [open, owner]);
}

export function ConfirmationProvider({ children }: { children: ReactNode }) {
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const current = useRef<Prompt | null>(null);
  const controls = useMemo(() => ({
    open(next: Prompt) {
      if (current.current) return;
      Keyboard.dismiss();
      current.current = next;
      setPrompt(next);
    },
    dismiss(owner: symbol) {
      if (current.current?.owner !== owner) return;
      current.current = null;
      setPrompt(null);
    },
  }), []);

  const finish = useCallback((approved: boolean) => {
    // Consume synchronously so two taps or a late event cannot submit twice.
    if (!prompt || current.current !== prompt) return;
    controls.dismiss(prompt.owner);
    if (approved) prompt.action.onPress();
  }, [controls, prompt]);

  return (
    <ConfirmationContext.Provider value={controls}>
      {children}
      {prompt && <ConfirmationDialog prompt={prompt} finish={finish} />}
    </ConfirmationContext.Provider>
  );
}

function ConfirmationDialog({ prompt, finish }: { prompt: Prompt; finish: (approved: boolean) => void }) {
  const heading = useRef<Text>(null);
  const insets = useSafeAreaInsets();
  const motion = useMotionAllowed();
  const shown = useRef<Prompt | null>(null);
  // iOS can refuse a native presentation without calling onShow. Release
  // only that unseen prompt so a later confirmation can still open.
  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const timeout = setTimeout(() => {
      if (shown.current !== prompt) finish(false);
    }, 5000);
    return () => clearTimeout(timeout);
  }, [finish, prompt]);
  const dismiss = () => finish(false);
  const { title, details, cancel, action } = prompt;
  return (
    <Modal visible transparent animationType={motion ? 'fade' : 'none'} onRequestClose={dismiss}
      accessibilityLabel={title} onShow={() => {
        shown.current = prompt;
        if (heading.current) AccessibilityInfo.sendAccessibilityEvent?.(heading.current, 'focus');
      }}>
      <View style={[styles.overlay, {
        paddingTop: insets.top + 20, paddingBottom: insets.bottom + 20,
        paddingLeft: insets.left + 20, paddingRight: insets.right + 20,
      }]}>
        <View accessible={false} style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true} onResponderRelease={dismiss} />
        <View accessibilityViewIsModal style={styles.card}>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <View style={styles.badge} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Ionicons name={action.style === 'destructive' ? 'alert-circle-outline' : 'help-circle-outline'}
                color="#9B1C31" size={28} />
            </View>
            <Text ref={heading} accessibilityRole="header" style={styles.title}>{title}</Text>
            <Text style={styles.details}>{details}</Text>
            <View style={styles.actions}>
              <Pressable accessibilityRole="button" onPress={dismiss}
                style={({ pressed }) => [styles.button, styles.secondary, pressed && styles.pressed]}>
                <Text style={styles.secondaryText}>{cancel}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" onPress={() => finish(true)}
                style={({ pressed }) => [styles.button, styles.primary, pressed && styles.pressed]}>
                <Text style={styles.primaryText}>{action.text}</Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(43, 28, 31, 0.48)' },
  card: { backgroundColor: '#FFFFFF', borderColor: '#ECE3E3', borderWidth: 1, borderRadius: 22,
    width: '100%', maxWidth: 420, maxHeight: '100%', overflow: 'hidden' },
  content: { padding: 22 },
  badge: { backgroundColor: '#FBECEC', width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center' },
  title: { marginTop: 14, fontSize: 21, fontWeight: '800', color: '#2B2525' },
  details: { color: '#635C5C', fontSize: 16, lineHeight: 23, marginTop: 8 },
  actions: { marginTop: 22, flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  button: { flexGrow: 1, minHeight: 48, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center', maxWidth: '100%' },
  primary: { backgroundColor: '#9B1C31' },
  primaryText: { color: '#FFFFFF', fontSize: 16, fontWeight: '700', textAlign: 'center' },
  secondary: { backgroundColor: '#FFFFFF', borderWidth: 1, borderColor: '#DAC9CC' },
  secondaryText: { fontSize: 16, fontWeight: '700', textAlign: 'center', color: '#8F1428' },
  pressed: { opacity: 0.75 },
});
