import { CameraView, useCameraPermissions } from "expo-camera";
import { useRouter } from "expo-router";
import { useRef, useState } from "react";
import {
	Alert,
	KeyboardAvoidingView,
	Modal,
	Platform,
	StyleSheet,
	Text,
	TextInput,
	View,
} from "react-native";
import JoinAlbumPreview from "@/components/JoinAlbumPreview";
import {
	Button,
	Card,
	IconButton,
	NavBar,
	Screen,
	ScreenScroll,
	SectionHeader,
} from "@/components/ui";
import { radius, space, theme, type } from "@/constants/theme";
import { type EventWithParticipants, useEventStore } from "@/store/eventStore";

export default function JoinEventScreen() {
	const router = useRouter();
	const { fetchEventByCode, isLoading, error, clearError } = useEventStore();

	const [code, setCode] = useState("");
	const [eventPreview, setEventPreview] = useState<EventWithParticipants | null>(null);
	const [step, setStep] = useState<"code" | "preview">("code");
	const [scannerVisible, setScannerVisible] = useState(false);
	const [permission, requestPermission] = useCameraPermissions();
	const hasScanned = useRef(false);

	async function handleLookup(eventCode?: string) {
		const trimmedCode = (eventCode || code).trim().toUpperCase();

		if (trimmedCode.length !== 6) {
			Alert.alert("Invalid Code", "Please enter a 6-character code");
			return;
		}

		clearError();
		const event = await fetchEventByCode(trimmedCode);

		if (event) {
			setEventPreview(event);
			setStep("preview");
		}
	}

	function handleBack() {
		setStep("code");
		setEventPreview(null);
		clearError();
	}

	function formatCode(text: string) {
		const pasted = text.match(/\/join\/([A-Z0-9]{6})/i) ?? text.match(/code:?\s*([A-Z0-9]{6})\b/i);
		return (pasted ? pasted[1] : text)
			.toUpperCase()
			.replace(/[^A-Z0-9]/g, "")
			.slice(0, 6);
	}

	async function handleOpenScanner() {
		if (!permission?.granted) {
			const result = await requestPermission();
			if (!result.granted) {
				Alert.alert("Camera Permission Required", "Please allow camera access to scan QR codes", [
					{ text: "OK" },
				]);
				return;
			}
		}
		hasScanned.current = false;
		setScannerVisible(true);
	}

	function handleBarCodeScanned({ data }: { data: string }) {
		if (hasScanned.current) return;
		hasScanned.current = true;

		// Extract event code from QR data
		// Could be just the code, or a URL like recapd://join/ABC123 or https://recapd.app/join/ABC123
		let eventCode = data;

		// Try to extract code from URL patterns
		const urlPatterns = [/\/join\/([A-Z0-9]{6})/i, /code=([A-Z0-9]{6})/i, /^([A-Z0-9]{6})$/i];

		for (const pattern of urlPatterns) {
			const match = data.match(pattern);
			if (match) {
				eventCode = match[1].toUpperCase();
				break;
			}
		}

		// Validate it looks like a code
		const cleanCode = eventCode
			.toUpperCase()
			.replace(/[^A-Z0-9]/g, "")
			.slice(0, 6);

		if (cleanCode.length === 6) {
			setScannerVisible(false);
			setCode(cleanCode);
			// Auto-lookup after scanning
			setTimeout(() => handleLookup(cleanCode), 300);
		} else {
			Alert.alert("Invalid QR Code", "This QR code doesn't contain a valid event code");
			hasScanned.current = false;
		}
	}

	if (step === "preview" && eventPreview) {
		return (
			<Screen edges="both">
				<NavBar title="Join album" onBack={handleBack} />
				<KeyboardAvoidingView
					style={styles.flex}
					behavior={Platform.OS === "ios" ? "padding" : "height"}
				>
					<ScreenScroll contentContainerStyle={styles.content}>
						<JoinAlbumPreview event={eventPreview} />
						<Button label="Use a different code" variant="ghost" size="md" onPress={handleBack} />
					</ScreenScroll>
				</KeyboardAvoidingView>
			</Screen>
		);
	}

	return (
		<Screen edges="both">
			<NavBar title="Join an album" onBack={() => router.back()} dismiss />
			<KeyboardAvoidingView
				style={styles.flex}
				behavior={Platform.OS === "ios" ? "padding" : "height"}
			>
				<ScreenScroll contentContainerStyle={styles.content}>
					<SectionHeader title="Got a code from the host?" />
					<Text style={styles.lede}>
						Type the six characters, or scan the QR they're holding up. No account needed.
					</Text>

					<Card>
						<TextInput
							style={styles.codeInput}
							placeholder="ABC123"
							placeholderTextColor={theme.textMuted}
							selectionColor={theme.accent}
							value={code}
							onChangeText={(text) => setCode(formatCode(text))}
							autoCapitalize="characters"
							autoCorrect={false}
							returnKeyType="go"
							onSubmitEditing={() => handleLookup()}
							accessibilityLabel="Album code"
							accessibilityHint="Enter the six character album code"
						/>
						{error ? (
							<Text style={styles.errorText} accessibilityLiveRegion="polite">
								{error}
							</Text>
						) : null}
					</Card>

					<Button
						label="Find the album"
						loading={isLoading}
						disabled={code.length !== 6}
						onPress={() => handleLookup()}
					/>

					<View style={styles.divider}>
						<View style={styles.dividerLine} />
						<Text style={styles.dividerText}>or</Text>
						<View style={styles.dividerLine} />
					</View>

					<Button
						label="Scan QR code"
						icon="camera"
						variant="secondary"
						onPress={handleOpenScanner}
						accessibilityHint="Opens the camera to scan the album QR code"
					/>
				</ScreenScroll>
			</KeyboardAvoidingView>

			<Modal
				visible={scannerVisible}
				animationType="slide"
				presentationStyle="fullScreen"
				onRequestClose={() => setScannerVisible(false)}
			>
				<View style={styles.scannerContainer}>
					<CameraView
						style={styles.camera}
						facing="back"
						barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
						onBarcodeScanned={handleBarCodeScanned}
					/>
					<View style={styles.scannerOverlay}>
						<View style={styles.scannerHeader}>
							<IconButton
								icon="x"
								accessibilityLabel="Close scanner"
								onPress={() => setScannerVisible(false)}
								size={44}
							/>
						</View>
						<View style={styles.scannerContent}>
							<View style={styles.scannerFrame}>
								<View style={[styles.corner, styles.cornerTL]} />
								<View style={[styles.corner, styles.cornerTR]} />
								<View style={[styles.corner, styles.cornerBL]} />
								<View style={[styles.corner, styles.cornerBR]} />
							</View>
							<Text style={styles.scannerHint}>Point the camera at the host's code</Text>
						</View>
					</View>
				</View>
			</Modal>
		</Screen>
	);
}

const CORNER = 34;

const styles = StyleSheet.create({
	flex: {
		flex: 1,
	},
	content: {
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
		paddingBottom: space.xxl,
		gap: space.lg,
	},
	lede: {
		...type.body,
		color: theme.textMuted,
		marginTop: -space.sm,
	},

	codeInput: {
		fontSize: 34,
		fontWeight: "800",
		letterSpacing: 10,
		textAlign: "center",
		color: theme.textPrimary,
		paddingVertical: space.md,
	},
	errorText: {
		...type.caption,
		fontWeight: "600",
		color: theme.danger,
		textAlign: "center",
		marginTop: space.sm,
	},

	divider: {
		flexDirection: "row",
		alignItems: "center",
		gap: space.md,
	},
	dividerLine: {
		flex: 1,
		height: StyleSheet.hairlineWidth,
		backgroundColor: theme.border,
	},
	dividerText: {
		...type.caption,
		color: theme.textFaint,
	},

	scannerContainer: {
		flex: 1,
		backgroundColor: "#000",
	},
	camera: {
		...StyleSheet.absoluteFillObject,
	},
	scannerOverlay: {
		flex: 1,
	},
	scannerHeader: {
		paddingTop: 56,
		paddingHorizontal: space.lg,
		alignItems: "flex-start",
	},
	scannerContent: {
		flex: 1,
		alignItems: "center",
		justifyContent: "center",
		gap: space.xxl,
		paddingBottom: 80,
	},
	scannerFrame: {
		width: 244,
		height: 244,
	},
	corner: {
		position: "absolute",
		width: CORNER,
		height: CORNER,
		borderColor: theme.accent,
	},
	cornerTL: {
		top: 0,
		left: 0,
		borderTopWidth: 3,
		borderLeftWidth: 3,
		borderTopLeftRadius: radius.lg,
	},
	cornerTR: {
		top: 0,
		right: 0,
		borderTopWidth: 3,
		borderRightWidth: 3,
		borderTopRightRadius: radius.lg,
	},
	cornerBL: {
		bottom: 0,
		left: 0,
		borderBottomWidth: 3,
		borderLeftWidth: 3,
		borderBottomLeftRadius: radius.lg,
	},
	cornerBR: {
		bottom: 0,
		right: 0,
		borderBottomWidth: 3,
		borderRightWidth: 3,
		borderBottomRightRadius: radius.lg,
	},
	scannerHint: {
		...type.bodyStrong,
		color: "#FFFFFF",
		textAlign: "center",
	},
});
