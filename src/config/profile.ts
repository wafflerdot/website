export type SocialId = 'discord' | 'twitch' | 'github' | 'steam';

export interface SocialLink {
	id: SocialId;
	label: string;
	handle: string;
	url: string;
	glow: string;
}

export type TrackPreset = 'golden-hour' | 'still-waters' | 'warm-dusk';

export interface Track {
	title: string;
	artist: string;
	cover: string;
	duration: number;
	preset: TrackPreset;
	/** Optional path to an audio file in /public (e.g. '/audio/song.mp3'). Uses built-in Web Audio synth when omitted. */
	src?: string;
}

export interface BackgroundConfig {
	type: 'image' | 'video';
	src: string;
	blurPx: number;
	brightness: number;
}

export interface DiscordConfig {
	userId: string;
	username: string;
	handle: string;
	url: string;
	useLanyard: boolean;
}

export interface ProfileConfig {
	username: string;
	displayName: string;
	siteTitle: string;
	siteDescription: string;
	bio: string;
	location: string;
	avatar: string;
	fallbackAvatar: string;
	background: BackgroundConfig;
	discord: DiscordConfig;
	socials: SocialLink[];
	tracks: Track[];
	showViews: boolean;
	clickToEnter: boolean;
	autoplay: boolean;
}

export const profile: ProfileConfig = {
	username: 'wafflerdot',
	displayName: 'waffle',
	siteTitle: 'rule britanna! - waffle',
	siteDescription: 'wafflerdot\'s website',
	bio: 'mechanical engineer & nice guy',
	location: 'United Kingdom of Great Britain and Northern Ireland',
	avatar: 'https://github.com/wafflerdot.png?size=256',
	fallbackAvatar: '/images/default-avatar.svg',
	background: {
		type: 'image',
		src: '/images/background.jpg',
		blurPx: 6,
		brightness: 0.72,
	},
	discord: {
		userId: '757284149793914900',
		username: 'Waffle',
		handle: '@wafflerdot',
		url: 'https://discord.com/users/757284149793914900',
		useLanyard: true,
	},
	socials: [
		{
			id: 'discord',
			label: 'Discord',
			handle: '@wafflerdot',
			url: 'https://discord.com/users/757284149793914900',
			glow: 'rgba(88, 101, 242, 0.78)',
		},
		{
			id: 'twitch',
			label: 'Twitch',
			handle: 'wafflerrs',
			url: 'https://twitch.tv/wafflerrs',
			glow: 'rgba(145, 70, 255, 0.78)',
		},
		{
			id: 'github',
			label: 'GitHub',
			handle: 'wafflerdot',
			url: 'https://github.com/wafflerdot',
			glow: 'rgba(255, 255, 255, 0.65)',
		},
		{
			id: 'steam',
			label: 'Steam',
			handle: 'wafflerrs',
			url: 'https://steamcommunity.com/id/wafflerrs/',
			glow: 'rgba(102, 192, 244, 0.78)',
		},
	],
	tracks: [
		{
			title: 'Golden Hour',
			artist: 'Ambient Piano',
			cover: '/images/cover.jpg',
			duration: 204,
			preset: 'golden-hour',
		},
		{
			title: 'Still Waters',
			artist: 'Ambient Piano',
			cover: '/images/cover.jpg',
			duration: 186,
			preset: 'still-waters',
		},
		{
			title: 'Warm Dusk',
			artist: 'Ambient Piano',
			cover: '/images/cover.jpg',
			duration: 220,
			preset: 'warm-dusk',
		},
	],
	showViews: false,
	clickToEnter: false,
	autoplay: true,
};
