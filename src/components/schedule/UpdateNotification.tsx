import { useAppColors } from "@/hooks/useAppColors";
import { useOTAUpdates } from "@/hooks/useOTAUpdates";
import { splashGate } from "@/lib/startup-splash";
import { useEffect } from "react";
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { Palette } from "@/constants/Palette";
import { ModalCard } from "@/components/ui/ModalCard";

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

  const closeUnlessDownloading = () => {
    if (!isDownloading) dismissUpdate();
  };

  return (
    <ModalCard
      testID="update-notification"
      visible={visible}
      onClose={closeUnlessDownloading}
      closeOnBackdrop={!isDownloading}
      footer={
        <View style={styles.buttons}>
          {error ? (
            <TouchableOpacity
              style={[styles.button, styles.dismissButton]}
              onPress={dismissUpdate}
            >
              <Text style={styles.dismissButtonText}>Dismiss</Text>
            </TouchableOpacity>
          ) : (
            <>
              <TouchableOpacity
                style={[styles.button, styles.laterButton]}
                onPress={dismissUpdate}
                disabled={isDownloading}
              >
                <Text
                  numberOfLines={1}
                  adjustsFontSizeToFit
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
                  <Text numberOfLines={1} adjustsFontSizeToFit style={styles.updateButtonText}>Update Now</Text>
                )}
              </TouchableOpacity>
            </>
          )}
        </View>
      }
    >
      <View style={styles.content}>
        <Text style={[styles.title, { color: error ? colors.danger : colors.success }]}>
          {error ? "Update Error" : "Update Available"}
        </Text>
        <Text style={[styles.message, { color: colors.text }]}>
          {error ||
            "A new version of the app is available. Update now for the latest features and improvements."}
        </Text>
      </View>
    </ModalCard>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 16,
    paddingTop: 16,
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
  buttons: {
    flexDirection: "row",
    gap: 12,
    paddingHorizontal: 16,
    paddingBottom: 16,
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
