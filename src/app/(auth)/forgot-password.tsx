import { AuthBrand, AuthPanel } from "@/components/AuthPanel";
import { MotionPressable as Pressable } from '@/components/motion';
import { Ionicons } from "@expo/vector-icons";
import { usePathname, useRouter } from "expo-router";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";

const COLORS = {
  primary: "#9B1C31",
  background: "#FFFFFF",
  textDark: "#2B2525",
  mutedText: "#635C5C",
  border: "#E8DDDF",
  inputBackground: "#FBF8F8",
  errorBackground: "#FDECEE",
  errorText: "#8F1428",
  successBackground: "#F7ECEE",
};

export default function ForgotPasswordScreen() {
  const router = useRouter();
  const fromLegacyLink = usePathname() === "/auth/reset-password";
  const insets = useSafeAreaInsets();
  const { requestPasswordReset, user, isPasswordRecovery, signOut } = useAuth();

  const pending = useRef(false);
  const [email, setEmail] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(
    fromLegacyLink ? "This reset link is no longer valid. Enter your email to request a new one." : null
  );

  const handleResetRequest = async () => {
    if (pending.current) return;
    const normalizedEmail = email.trim();

    if (!normalizedEmail) {
      setErrorMessage("Enter your email address.");
      return;
    }

    pending.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);
    setMessage(null);
    try {
      const error = await requestPasswordReset(normalizedEmail);
      if (error) {
        setErrorMessage(error.status === 429
          ? "Too many reset requests. Please try again later. Closing the app will not reset this limit."
          : "Could not send the reset link. Check your connection and try again.");
        return;
      }
      setMessage("If an account exists, we sent a reset email. Check your inbox and Junk or Spam folder. Open it on any device to choose a new password. Use the latest code if prompted. Codes expire and only work once.");
    } catch {
      setErrorMessage("Could not send the reset link. Check your connection and try again.");
    } finally {
      pending.current = false;
      setIsSubmitting(false);
    }
  };

  async function leaveRecovery() {
    if (user && !isPasswordRecovery) {
      router.replace("/");
      return;
    }
    if (isPasswordRecovery && await signOut()) {
      setErrorMessage("Unable to sign out. Please try again.");
      return;
    }
    router.replace({ pathname: "/sign-in", params: { email: email.trim() } } as never);
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        nativeID="clu-auth-page-forgot-password"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(insets.top + 32, 56),
            paddingBottom: Math.max(insets.bottom + 24, 32),
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <AuthPanel>
          <AuthBrand>
            <View style={styles.brandIcon}>
              <Ionicons name="key-outline" size={34} color="#FFFFFF" />
            </View>
          </AuthBrand>

          <Text accessibilityRole="header" aria-level={1} style={styles.title}>Reset your password</Text>

          <Text style={styles.subtitle}>
            Enter the email address connected to your Clu account.
          </Text>

          <Text style={styles.label}>Email address</Text>

          <TextInput
            style={styles.input}
            accessibilityLabel="Email address"
            value={email}
            onChangeText={setEmail}
            placeholder="student@example.com"
            placeholderTextColor={COLORS.mutedText}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="email-address"
            textContentType="emailAddress"
            autoComplete="email"
            editable={!isSubmitting}
            returnKeyType="done"
            onSubmitEditing={() => {
              void handleResetRequest();
            }}
          />

          {message ? (
            <View style={styles.messageBox} accessibilityLiveRegion="polite">
              <Text style={styles.messageText}>{message}</Text>
            </View>
          ) : null}

          {errorMessage ? (
            <View style={styles.errorBox} accessibilityRole="alert">
              <Ionicons
                name="alert-circle-outline"
                size={18}
                color={COLORS.errorText}
              />
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          ) : null}

          <Pressable
            accessibilityRole="button"
            style={[
              styles.primaryButton,
              isSubmitting && styles.primaryButtonDisabled,
            ]}
            onPress={() => {
              void handleResetRequest();
            }}
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.primaryButtonText}>
                Send Reset Link
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            style={styles.secondaryButton}
            onPress={() => { void leaveRecovery(); }}
            disabled={isSubmitting}
          >
            <Text style={styles.secondaryButtonText}>
              {user && !isPasswordRecovery ? "Return to Clu" : "Return to Sign In"}
            </Text>
          </Pressable>
        </AuthPanel>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: COLORS.background,
  },

  scrollContent: {
    flexGrow: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
  },

  brandIcon: {
    width: 68,
    height: 68,
    borderRadius: 20,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 22,
    backgroundColor: COLORS.primary,
  },

  title: {
    fontSize: 28,
    fontWeight: "900",
    color: COLORS.textDark,
    textAlign: "center",
  },

  subtitle: {
    marginTop: 10,
    marginBottom: 30,
    fontSize: 15,
    lineHeight: 22,
    color: COLORS.mutedText,
    textAlign: "center",
  },

  label: {
    marginBottom: 8,
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.textDark,
  },

  input: {
    minHeight: 54,
    paddingVertical: 12,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    paddingHorizontal: 16,
    backgroundColor: COLORS.inputBackground,
    fontSize: 16,
    color: COLORS.textDark,
  },

  messageBox: {
    marginTop: 18,
    padding: 13,
    borderRadius: 10,
    backgroundColor: COLORS.successBackground,
  },

  messageText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
    color: COLORS.primary,
    textAlign: "center",
  },

  errorBox: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    marginTop: 18,
    padding: 12,
    borderRadius: 10,
    backgroundColor: COLORS.errorBackground,
  },

  errorText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
    color: COLORS.errorText,
  },

  primaryButton: {
    minHeight: 54,
    marginTop: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.primary,
  },

  primaryButtonDisabled: {
    opacity: 0.65,
  },

  primaryButtonText: {
    fontSize: 16,
    fontWeight: "900",
    color: "#FFFFFF",
  },

  secondaryButton: {
    minHeight: 48,
    marginTop: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  secondaryButtonText: {
    fontSize: 14,
    fontWeight: "800",
    color: COLORS.primary,
    textAlign: "center",
  },
});
