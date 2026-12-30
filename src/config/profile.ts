export type SocialId = 'discord' | 'twitch' | 'github' | 'steam';

export interface SocialLink {
	id: SocialId;
	label: string;
	handle: string;
	url: string;
	glow: string;
}

export interface Track {
	title: string;
	artist?: string;
	cover: string;
	duration: number;
	/** Path to an audio file in /public (e.g. '/audio/song.opus'). */
	src: string;
	/** Optional landline-filtered version of the same track for Landline Mode. */
	landlineSrc?: string;
	/** Optional linear gain trims for perceptual loudness matching between normal and landline versions. */
	normalGain?: number;
	landlineGain?: number;
}

export interface BackgroundConfig {
	type: 'image' | 'video';
	src: string;
	blurPx?: number;
	brightness?: number;
}

export interface DiscordConfig {
	userId: string;
	username: string;
	handle: string;
	url: string;
	avatar?: string;
	useLanyard: boolean;
}

export interface ProfileConfig {
	username: string;
	displayName: string;
	siteTitle: string;
	siteDescription: string;
	bio: string;
	location: string;
	website?: {
		label: string;
		url: string;
	};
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
	website: {
		label: 'urchin.gg',
		url: 'https://urchin.gg',
	},
	avatar: 'https://github.com/wafflerdot.png?size=256',
	fallbackAvatar: '/images/default-avatar.svg',
	background: {
		type: 'image',
		src: '/images/background.webp',
		blurPx: 0,
		brightness: 1,
	},
	discord: {
		userId: '757284149793914900',
		username: 'Waffle',
		handle: '@wafflerdot',
		url: 'https://discord.com/users/757284149793914900',
		avatar: '/images/wafflerdot.gif',
		useLanyard: false,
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
			title: 'I Vow to Thee My Country - Gustav Holst',
			cover: '/images/union-flag-square.webp',
			duration: 173,
			src: '/audio/I%20Vow%20to%20Thee%20My%20Country.opus',
			landlineSrc: '/audio/landline/I%20Vow%20to%20Thee%20My%20Country%20but%20Landline.wav',
			normalGain: 0.78,
			landlineGain: 0.9,
		},
		{
			title: 'Auld Lang Syne - Robert Burns',
			cover: '/images/union-flag-square.webp',
			duration: 175,
			src: '/audio/Auld%20Lang%20Syne.opus',
			landlineSrc: '/audio/landline/Auld%20Lang%20Syne%20but%20Landline.wav',
			normalGain: 0.48,
			landlineGain: 1.07,
		},
		{
			title: 'Jack\'s the Lad - Fantasia on British Sea Songs',
			cover: '/images/union-flag-square.webp',
			duration: 130,
			src: '/audio/Jacks%20the%20Lad.opus',
			landlineSrc: '/audio/landline/Jacks%20the%20Lad%20but%20Landline.wav',
			normalGain: 0.6,
			landlineGain: 1.44,
		},
		{
			title: 'Crown Imperial - Sir William Walton',
			cover: '/images/union-flag-square.webp',
			duration: 413,
			src: '/audio/Crown%20Imperial.opus',
			landlineSrc: '/audio/landline/Crown%20Imperial%20but%20Landline.wav',
			normalGain: 0.95,
			landlineGain: 0.94,
		},
	],
	showViews: true,
	clickToEnter: true,
	autoplay: true,
};
