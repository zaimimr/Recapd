import { render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

jest.mock("@expo/vector-icons/Feather", () => "Feather");

import Button from "@/components/ui/Button";

describe("shared button", () => {
	test("lets a long label wrap to a second line and grow the button", () => {
		const screen = render(
			<Button label="Save every photo from this album to my phone" testID="button" />
		);

		const label = screen.getByText("Save every photo from this album to my phone");
		const shell = StyleSheet.flatten(screen.getByTestId("button").props.style);

		expect(label.props.numberOfLines).toBe(2);
		expect(StyleSheet.flatten(label.props.style).flexShrink).toBe(1);
		expect(shell.height).toBeUndefined();
		expect(shell.minHeight).toBe(54);
	});
});
