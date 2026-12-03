import { Ionicons } from "@expo/vector-icons";
import { LoadingState } from "@/components/LoadingState";
import {
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import React, { useEffect, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";

import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useAuth } from "@/context/AuthContext";
import { supabase } from "@/lib/supabase";

const COLORS = {
  primary: "#9B1C31",
  background: "#FFFFFF",
  textDark: "#2B2525",
  errorBackground: "#FDECEE",
  errorText: "#8F1428",
};

export default function AuthCallbackScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();

  const {
    code,
    error_description: errorDescription,
  } = useLocalSearchParams<{
    code?: string;
    error_description?: string;
  }>();

  const { isRestoringSession } = useAuth();

  const [errorMessage, setErrorMessage] = useState<string | null>(
    null
  );

  useEffect(() => {
    if (isRestoringSession) {
      return;
    }

    if (errorDescription || (code !== undefined && (typeof code !== "string" || code.length > 2048))) {
      setErrorMessage("This verification link is invalid or has expired.");
      return;
    }

    // Android/Expo may restore this route after the original
    // authentication link has already been consumed.
    //
    // If there is no fresh PKCE code, leave the stale callback
    // route instead of displaying an endless/error verification state.
    if (!code) {
      router.replace("/sign-in" as never);
      return;
    }

    let isCancelled = false;

    const completeAuthentication = async () => {
      setErrorMessage(null);

      const { error } =
        await supabase.auth.exchangeCodeForSession(code);

      if (isCancelled) {
        return;
      }

      if (error) {
        setErrorMessage(
          "Clu could not complete email verification."
        );
        return;
      }
    };

    void completeAuthentication();

    return () => {
      isCancelled = true;
    };
  }, [
    code,
    errorDescription,
    isRestoringSession,
    router,
  ]);

  return (
    <ScrollView nativeID="clu-auth-result-verification" style={styles.page} contentContainerStyle={[styles.screen, { paddingTop: insets.top + 24, paddingBottom: insets.bottom + 24 }]}>
      {errorMessage ? (
        <>
          <View style={styles.brandIcon}>
            <Ionicons name="alert-outline" size={36} color="#FFFFFF" />
          </View>
          <Text accessibilityRole="header" style={styles.title}>Verification failed</Text>
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>
              {errorMessage}
            </Text>
          </View>

          <Pressable
            accessibilityRole="button"
            style={styles.button}
            onPress={() =>
              router.replace("/sign-in" as never)
            }
          >
            <Text style={styles.buttonText}>
              Return to Sign In
            </Text>
          </Pressable>
        </>
      ) : (
        <LoadingState title="Verifying your email" />
      )}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: COLORS.background },
  screen: {
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: COLORS.background,
  },

  brandIcon: {
    width: 68,
    height: 68,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 18,
    backgroundColor: COLORS.primary,
  },

  title: {
    fontSize: 27,
    fontWeight: "900",
    color: COLORS.textDark,
    textAlign: "center",
  },

  errorBox: {
    width: "100%",
    marginTop: 24,
    padding: 14,
    borderRadius: 10,
    backgroundColor: COLORS.errorBackground,
  },

  errorText: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "700",
    color: COLORS.errorText,
    textAlign: "center",
  },

  button: {
    width: "100%",
    minHeight: 54,
    marginTop: 20,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 12,
    backgroundColor: COLORS.primary,
  },

  buttonText: {
    fontSize: 16,
    fontWeight: "900",
    color: "#FFFFFF",
  },
});
