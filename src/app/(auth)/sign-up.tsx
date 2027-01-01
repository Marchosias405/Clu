import { AuthBrand, AuthPanel } from "@/components/AuthPanel";
import { DemoButton, useAuthEntry } from "@/demo/StudentDemo";
import LegalLinks from "@/components/LegalLinks";
import SocialSignInButtons from "@/components/SocialSignInButtons";
import { MotionPressable as Pressable } from '@/components/motion';
import { Ionicons } from "@expo/vector-icons";
import { useLocalSearchParams, useRouter } from "expo-router";
import React, { useRef, useState } from "react";
import {
  ActivityIndicator,
  Image,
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

// Email quota and request throttling have different causes. Neither is
// cleared by restarting the app; Auth does not provide an exact retry time.
function signupRateLimitMessage(error: { code?: string; status?: number }) {
  if (error.code === "over_email_send_rate_limit") {
    return "Verification emails are temporarily limited. Please try again later. Restarting the app won't reset this limit.";
  }
  if (error.code === "over_request_rate_limit" || error.status === 429) {
    return "Too many attempts. Please wait before trying again. Restarting the app won't reset this limit.";
  }
  return null;
}

export default function SignUpScreen() {
  const router = useRouter();
  const params = useLocalSearchParams<{ verify?: string; email?: string; ref?: string }>();
  const insets = useSafeAreaInsets();
  const { signUp, resendVerification } = useAuth();

  const [email, setEmail] = useState("");
  const [referralCode, setReferralCode] = useState(typeof params.ref === "string" ? params.ref.trim().toUpperCase() : "");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [emailBusy, setIsSubmitting] = useState(false);
  const [socialBusy, setSocialBusy] = useState(false);
  const { busy, enter } = useAuthEntry();
  const isSubmitting = busy || emailBusy || socialBusy;
  const [isResending, setIsResending] = useState(false);
  const [verificationEmail, setVerificationEmail] = useState<string | null>(
    params.verify === "1" ? (typeof params.email === "string" ? params.email.trim().toLowerCase() : "") : null
  );
  const requestInFlight = useRef(false);
  const verificationBusy = isResending;
  const [message, setMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleSignUp = () => {
    if (requestInFlight.current || isSubmitting) return;
    const normalizedEmail = email.trim().toLowerCase();

    if (!normalizedEmail || !password || !confirmPassword) {
      setErrorMessage("Complete all required fields.");
      return;
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      setErrorMessage("Enter a valid email address.");
      return;
    }

    if (password.length < 8) {
      setErrorMessage("Your password must contain at least 8 characters.");
      return;
    }

    if (password !== confirmPassword) {
      setErrorMessage("The passwords do not match.");
      return;
    }

    const invite = referralCode.trim().toUpperCase();
    if (invite && !/^[A-F0-9]{16}$/.test(invite)) {
      setErrorMessage("Check the 16-character invite code, or leave it blank to continue.");
      return;
    }

    return enter(() => submitEmail(normalizedEmail, invite));
  };

  const submitEmail = async (normalizedEmail: string, invite: string) => {
    requestInFlight.current = true;
    setIsSubmitting(true);
    setErrorMessage(null);
    setMessage(null);

    try {
      const result = await signUp(normalizedEmail, password, invite || undefined);

      if (result.error) {
        const alreadyRegistered =
          result.error.code === "user_already_exists" ||
          result.error.code === "email_exists";
        setErrorMessage(
          signupRateLimitMessage(result.error) ??
            (alreadyRegistered
              ? "This email is already registered. Sign in with your existing password or reset it."
              : invite ? "Unable to sign up. Check your details and invite code, or clear the code and try again." : "Unable to create the account. Check your information and try again.")
        );
        requestInFlight.current = false;
        setIsSubmitting(false);
        return;
      }

      if (result.verificationRequired) {
        // A no-session response can also hide an existing, verified account.
        // It does not prove a new account was created or an email was sent.
        setVerificationEmail(normalizedEmail);
        setPassword("");
        setConfirmPassword("");
        setPasswordVisible(false);
        setMessage(
          "If this address needs verification, check your inbox and spam folder for a verification link. Open it on any device, then return here to sign in."
        );
        requestInFlight.current = false;
        setIsSubmitting(false);
      }
      // With a session, the auth navigator takes over.
    } catch {
      setErrorMessage(
        "Unable to complete signup. Check your connection and try again."
      );
      requestInFlight.current = false;
      setIsSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    if (requestInFlight.current) return;
    const address = verificationEmail?.trim().toLowerCase();
    if (!address || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setErrorMessage("Enter the email address you used to sign up.");
      return;
    }
    requestInFlight.current = true;

    setIsResending(true);
    setErrorMessage(null);
    setMessage(null);

    try {
      const error = await resendVerification(address);
      if (error) {
        setErrorMessage(
          signupRateLimitMessage(error) ??
            "Unable to resend the verification email."
        );
      } else {
        setMessage(
          "If this address still needs verification, check your inbox and spam folder for a verification link. Open it on any device, then return here to sign in."
        );
      }
    } catch {
      setErrorMessage(
        "Unable to request another email. Check your connection and try again."
      );
    } finally {
      requestInFlight.current = false;
      setIsResending(false);
    }
  };

  if (verificationEmail !== null) {
    return (
      <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === "ios" ? "padding" : "height"}>
      <ScrollView
        nativeID="clu-auth-page-verify-email"
        style={styles.screen}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(insets.top + 32, 56),
            paddingBottom: Math.max(insets.bottom + 24, 32),
          },
        ]}
      >
        <AuthPanel>
          <AuthBrand>
            <View style={styles.brandIcon}>
              <Ionicons name="mail-outline" size={34} color="#FFFFFF" />
            </View>
          </AuthBrand>

          <Text accessibilityRole="header" aria-level={1} style={styles.title}>Check your email</Text>

          <Text style={styles.subtitle}>
            Open the verification link on any device. Then return to Clu and sign in.
          </Text>
          <Text style={styles.label}>Email address</Text>
          <TextInput
            style={styles.input}
            accessibilityLabel="Verification email address"
            value={verificationEmail}
            onChangeText={value => {
              setVerificationEmail(value);
              setErrorMessage(null);
              setMessage(null);
            }}
            placeholder="student@example.com"
            placeholderTextColor={COLORS.mutedText}
            autoCapitalize="none" autoCorrect={false}
            keyboardType="email-address" autoComplete="email"
            editable={!verificationBusy}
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
            style={[styles.primaryButton, verificationBusy && styles.primaryButtonDisabled]}
            accessibilityRole="button"
            disabled={verificationBusy}
            onPress={() => router.replace({ pathname: "/sign-in", params: { email: verificationEmail.trim().toLowerCase() } })}
          >
            <Text style={styles.primaryButtonText}>Return to Sign In</Text>
          </Pressable>

          <Text style={styles.accountGuidance}>
            Already registered? Sign in with your existing password or reset it.
            Verified accounts do not need another verification email.
          </Text>

          <Pressable
            accessibilityRole="button"
            style={[
              styles.secondaryButton,
              verificationBusy && styles.primaryButtonDisabled,
            ]}
            onPress={() => {
              void handleResendVerification();
            }}
            disabled={verificationBusy}
          >
            {isResending ? (
              <ActivityIndicator color={COLORS.primary} />
            ) : (
              <Text style={styles.secondaryButtonText}>
                Resend Verification Email
              </Text>
            )}
          </Pressable>

          <Pressable
            accessibilityRole="button"
            style={styles.secondaryButton}
            onPress={() => router.replace("/forgot-password" as never)}
            disabled={verificationBusy}
          >
            <Text style={styles.secondaryButtonText}>Forgot Password?</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            style={styles.secondaryButton}
            onPress={() => {
              setVerificationEmail(null);
              setMessage(null);
              setErrorMessage(null);
            }}
            disabled={verificationBusy}
          >
            <Text style={styles.secondaryButtonText}>Use a different email</Text>
          </Pressable>
          <LegalLinks disabled={verificationBusy} />
        </AuthPanel>
      </ScrollView>
      </KeyboardAvoidingView>
    );
  }

  return (
    <KeyboardAvoidingView
      style={styles.screen}
      behavior={Platform.OS === "ios" ? "padding" : "height"}
    >
      <ScrollView
        nativeID="clu-auth-page-sign-up"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingTop: Math.max(insets.top + 24, 44),
            paddingBottom: Math.max(insets.bottom + 24, 32),
          },
        ]}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
      >
        <AuthPanel>
          <AuthBrand>
            <Image source={require("@/assets/images/splash-icon.png")} style={styles.brandLogo} resizeMode="contain" accessible={false} />
            <Text style={styles.brandName}>Clu</Text>
          </AuthBrand>
          <Text accessibilityRole="header" aria-level={1} style={styles.title}>Create your account</Text>
          <Text style={styles.subtitle}>
            Join with any email. Verify an SFU email to earn 100 points, write course reviews and see classmates’ full profiles when sharing yours.
          </Text>

          <SocialSignInButtons signup disabled={isSubmitting} invite={referralCode} onBusy={setSocialBusy} onError={setErrorMessage} />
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
          />

          <Text style={[styles.label, styles.spacedLabel]}>Invite code (optional)</Text>
          <TextInput
            style={styles.input} accessibilityLabel="Invite code (optional)"
            placeholder="16-character code" placeholderTextColor={COLORS.mutedText}
            value={referralCode} onChangeText={setReferralCode} autoCapitalize="characters"
            autoCorrect={false} editable={!isSubmitting} maxLength={32}
          />
          {!!referralCode && <Text style={styles.accountGuidance}>Your SFU-verified friend earns 50 points when you verify your new account with an SFU email.</Text>}

          <Text style={[styles.label, styles.spacedLabel]}>Password</Text>

          <View style={styles.passwordInputContainer}>
            <TextInput
              style={styles.passwordInput}
              accessibilityLabel="Password"
              value={password}
              onChangeText={setPassword}
              placeholder="At least 8 characters"
              placeholderTextColor={COLORS.mutedText}
              secureTextEntry={!passwordVisible}
              textContentType="newPassword"
              autoComplete="new-password"
              editable={!isSubmitting}
            />

            <Pressable
              accessibilityRole="button"
              style={styles.visibilityButton}
              onPress={() => setPasswordVisible((current) => !current)}
              disabled={isSubmitting}
              accessibilityLabel={
                passwordVisible ? "Hide password" : "Show password"
              }
            >
              <Ionicons
                name={passwordVisible ? "eye-off-outline" : "eye-outline"}
                size={21}
                color={COLORS.mutedText}
              />
            </Pressable>
          </View>

          <Text style={[styles.label, styles.spacedLabel]}>
            Confirm password
          </Text>
          <TextInput
            style={styles.input}
            accessibilityLabel="Confirm password"
            value={confirmPassword}
            onChangeText={setConfirmPassword}
            placeholder="Enter your password again"
            placeholderTextColor={COLORS.mutedText}
            secureTextEntry={!passwordVisible}
            textContentType="newPassword"
            autoComplete="new-password"
            editable={!isSubmitting}
            returnKeyType="done"
            onSubmitEditing={() => {
              void handleSignUp();
            }}
          />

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

          <LegalLinks disabled={isSubmitting} />

          <Pressable
            accessibilityRole="button"
            style={[
              styles.primaryButton,
              isSubmitting && styles.primaryButtonDisabled,
            ]}
            onPress={() => {
              void handleSignUp();
            }}
            disabled={isSubmitting}
          >
            {emailBusy ? (
              <ActivityIndicator color="#FFFFFF" />
            ) : (
              <Text style={styles.primaryButtonText}>Create Account</Text>
            )}
          </Pressable>

          <View nativeID="clu-sign-up-links">
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => router.replace("/sign-in" as never)}
              disabled={isSubmitting}
            >
              <Text style={styles.secondaryButtonText}>
                Already have an account? Sign In
              </Text>
            </Pressable>
            <Pressable
              accessibilityRole="button"
              style={styles.secondaryButton}
              onPress={() => router.replace("/forgot-password" as never)}
              disabled={isSubmitting}
            >
              <Text style={styles.secondaryButtonText}>Forgot Password?</Text>
            </Pressable>
          </View>
          <DemoButton disabled={isSubmitting} />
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

  accountGuidance: {
    marginTop: 20,
    fontSize: 14,
    lineHeight: 21,
    color: COLORS.textDark,
    textAlign: "center",
  },

  brandLogo: { width: 68, height: 68, alignSelf: "center", marginBottom: 16 },
  brandIcon: {
    width: 68,
    height: 68,
    borderRadius: 20,
    alignSelf: "center",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: COLORS.primary,
    marginBottom: 16,
  },

  brandName: {
    alignSelf: "center",
    marginBottom: 24,
    fontSize: 20,
    fontWeight: "900",
    color: COLORS.primary,
  },

  title: {
    fontSize: 28,
    fontWeight: "900",
    color: COLORS.textDark,
    textAlign: "center",
  },

  subtitle: {
    marginTop: 9,
    marginBottom: 28,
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

  spacedLabel: {
    marginTop: 17,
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

  passwordInputContainer: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: 12,
    backgroundColor: COLORS.inputBackground,
  },

  passwordInput: {
    flex: 1,
    minHeight: 54,
    paddingVertical: 12,
    paddingLeft: 16,
    fontSize: 16,
    color: COLORS.textDark,
  },

  visibilityButton: {
    alignSelf: "stretch",
    width: 52,
    minHeight: 54,
    paddingVertical: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  messageBox: {
    marginBottom: 16,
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
    paddingHorizontal: 16,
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
    textAlign: "center",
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
