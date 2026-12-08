import { useAppColors } from "@/hooks/useAppColors";
import { useOTAUpdates } from "@/hooks/useOTAUpdates";
import { splashGate } from "@/lib/startup-splash";
import { useEffect } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { BlackAlpha, Palette } from "@/constants/Palette";
import { AppModal } from "@/components/ui/AppModal";

const BACKDROP_PADDING = 24;

export function UpdateNotification() {
  const {
    isUpdateAvailable,
    isDownloading,
    error,
    downloadAndRestart,
    dismissUpdate,
  } = useOTAUpdates();
  const colors = useAppColors();

  const visible = isUpdateAvailable || !!error;

  useEffect(() => {
    if (visible) splashGate.showOverlay();
  }, [visible]);

  if (!visible) {
    return null;
  }

  return (
    <AppModal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={() => { if (!isDownloading) dismissUpdate(); }}
      statusBarTranslucent
      {...(Platform.OS === "ios" && { presentationStyle: "overFullScreen" })}
    >
      {(screenInsets) => (
        <Pressable
          testID="update-notification-backdrop"
          style={[
            styles.backdrop,
            {
              paddingLeft: BACKDROP_PADDING + screenInsets.paddingLeft,
              paddingRight: BACKDROP_PADDING + screenInsets.paddingRight,
            },
          ]}
          onPress={() => { if (!isDownloading) dismissUpdate(); }}
        >
          <Pressable
            style={[styles.modalCard, { backgroundColor: colors.card }]}
            onPress={(e) => e.stopPropagation()}
          >
            {error ? (
              <View style={styles.content}>
                <Text style={[styles.title, { color: colors.danger }]}>
                  Update Error
                </Text>
                <Text style={[styles.message, { color: colors.text }]}>
                  {error}
                </Text>
                <TouchableOpacity
                  style={[styles.button, styles.dismissButton]}
                  onPress={dismissUpdate}
                >
                  <Text style={styles.dismissButtonText}>Dismiss</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.content}>
                <Text style={[styles.title, { color: colors.success }]}>
                  Update Available
                </Text>
                <Text style={[styles.message, { color: colors.text }]}>
                  A new version of the app is available. Update now for the latest
                  features and improvements.
                </Text>

                <View style={styles.buttonContainer}>
                  <TouchableOpacity
                    style={[styles.button, styles.laterButton]}
                    onPress={dismissUpdate}
                    disabled={isDownloading}
                  >
                    <Text
                      style={[styles.laterButtonText, { color: colors.link }]}
                    >
                      Later
                    </Text>
                  </TouchableOpacity>

                  <TouchableOpacity
                    style={[
                      styles.button,
                      styles.updateButton,
                      { backgroundColor: colors.link },
                      isDownloading && styles.disabledButton,
                    ]}
                    onPress={downloadAndRestart}
                    disabled={isDownloading}
                  >
                    {isDownloading ? (
                      <View style={styles.loadingContainer}>
                        <ActivityIndicator color={Palette.white} size="small" />
                        <Text style={styles.updateButtonText}>Updating...</Text>
                      </View>
                    ) : (
                      <Text style={styles.updateButtonText}>Update Now</Text>
                    )}
                  </TouchableOpacity>
                </View>
              </View>
            )}
          </Pressable>
        </Pressable>
      )}
    </AppModal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: BlackAlpha[50],
    justifyContent: "center",
    alignItems: "center",
    paddingVertical: BACKDROP_PADDING,
  },
  modalCard: {
    width: "100%",
    maxWidth: 340,
    borderRadius: 12,
    shadowColor: Palette.shadow,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 5,
  },
  content: {
    padding: 16,
  },
  title: {
    fontSize: 17,
    fontWeight: "600",
    marginBottom: 8,
  },
  message: {
    fontSize: 15,
    lineHeight: 20,
    marginBottom: 16,
  },
  buttonContainer: {
    flexDirection: "row",
    gap: 12,
  },
  button: {
    flex: 1,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  laterButton: {
    backgroundColor: Palette.transparent,
  },
  laterButtonText: {
    fontSize: 16,
    fontWeight: "500",
  },
  updateButton: {
    backgroundColor: Palette.systemBlue,
  },
  updateButtonText: {
    color: Palette.white,
    fontSize: 16,
    fontWeight: "600",
  },
  dismissButton: {
    backgroundColor: Palette.transparent,
    borderWidth: 1,
    borderColor: Palette.systemRed,
  },
  dismissButtonText: {
    color: Palette.systemRed,
    fontSize: 16,
    fontWeight: "500",
  },
  disabledButton: {
    opacity: 0.6,
  },
  loadingContainer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
});
