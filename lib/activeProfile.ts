import { useAuthStore } from "@/store/authStore";
import { supabase } from "./supabase";

export async function hasActiveProfile(profileId: string | null): Promise<boolean> {
	if (!profileId) return false;
	try {
		const { data, error } = await supabase.auth.getSession();
		const profile = useAuthStore.getState().user;
		return (
			!error &&
			profile?.id === profileId &&
			Boolean(data.session?.user.id) &&
			profile.auth_user_id === data.session?.user.id
		);
	} catch {
		return false;
	}
}
