// Outline writes an emoji in a text as its short name, such as "tada". Most are what the emoji is called. These are not.
import { loadFrimousseData } from '@blocknote/core/emoji-data';

const SHORT = `+1 👍 thumbsup 👍 -1 👎 thumbsdown 👎 smile 😄 smiley 😃 grinning 😀 grin 😁 laughing 😆 satisfied 😆 sweat_smile 😅 joy 😂 slightly_smiling_face 🙂 wink 😉 blush 😊 innocent 😇
heart_eyes 😍 kissing_heart 😘 yum 😋 stuck_out_tongue 😛 stuck_out_tongue_winking_eye 😜 hugging_face 🤗 unamused 😒 smirk 😏 grimacing 😬 relieved 😌 pensive 😔 sleepy 😪 sleeping 😴 mask 😷
sunglasses 😎 confused 😕 worried 😟 open_mouth 😮 astonished 😲 flushed 😳 cry 😢 sob 😭 scream 😱 disappointed 😞 sweat 😓 weary 😩 triumph 😤 rage 😡 angry 😠 robot_face 🤖 hankey 💩 poop 💩 see_no_evil 🙈
heart ❤️ 100 💯 boom 💥 dizzy 💫 sweat_drops 💦 speech_balloon 💬 thought_balloon 💭 zzz 💤 wave 👋 ok_hand 👌 v ✌️ point_left 👈 point_right 👉 point_up_2 👆 point_down 👇 point_up ☝️ fist ✊ facepunch 👊 punch 👊
clap 👏 raised_hands 🙌 pray 🙏 muscle 💪 shrug 🤷 facepalm 🤦 face_palm 🤦 dog 🐶 cat 🐱 bee 🐝 apple 🍎 coffee ☕ beer 🍺 beers 🍻 champagne 🍾 cake 🍰 birthday 🎂 earth_americas 🌎 earth_africa 🌍 earth_asia 🌏
office 🏢 rotating_light 🚨 car 🚗 truck 🚚 ship 🚢 hourglass ⌛ hourglass_flowing_sand ⏳ sunny ☀️ partly_sunny ⛅ zap ⚡ star2 🌟 tada 🎉 gift 🎁 first_place_medal 🥇 second_place_medal 🥈 third_place_medal 🥉
dart 🎯 art 🎨 no_bell 🔕 mega 📣 musical_note 🎵 iphone 📱 phone ☎️ computer 💻 cd 💿 tv 📺 mag 🔍 mag_right 🔎 bulb 💡 book 📖 page_facing_up 📄 moneybag 💰 dollar 💵
chart_with_upwards_trend 📈 chart_with_downwards_trend 📉 email ✉️ e-mail 📧 inbox_tray 📥 outbox_tray 📤 mailbox 📫 pencil2 ✏️ pencil 📝 file_folder 📁 date 📅 calendar 📆 spiral_calendar_pad 🗓️
lock 🔒 unlock 🔓 link 🔗 arrow_up ⬆️ arrow_right ➡️ arrow_down ⬇️ arrow_left ⬅️ arrows_counterclockwise 🔄 recycle ♻️ white_check_mark ✅ heavy_check_mark ✔️ ballot_box_with_check ☑️ x ❌ negative_squared_cross_mark ❎
exclamation ❗ heavy_exclamation_mark ❗ question ❓ grey_question ❔ grey_exclamation ❕ bangbang ‼️ heavy_plus_sign ➕ heavy_minus_sign ➖ information_source ℹ️ new 🆕 ok 🆗 sos 🆘 large_blue_circle 🔵 large_green_circle 🟢
large_yellow_circle 🟡 large_orange_circle 🟠 checkered_flag 🏁 triangular_flag_on_post 🚩 gem 💎 speaker 🔈 sound 🔉 loud_sound 🔊 no_entry_sign 🚫 one 1️⃣ two 2️⃣ three 3️⃣ four 4️⃣ five 5️⃣ six 6️⃣ seven 7️⃣ eight 8️⃣ nine 9️⃣ zero 0️⃣`;

const plain = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();

/** Outline's page icons that are drawings, by what they show, where the emoji is not called the same. */
const DRAWINGS = `academicCap 🎓 graduation-cap 🎓 beaker 🧪 flask 🧪 vial 🧪 buildingBlocks 🧱 cubes 🧱 cube 🧊 collection 📚 library 📚 book-open 📖 book 📖 browser 🌐 internet 🌐 globe 🌐 cloud ☁️ code 💻 terminal 💻 laptop 💻 server 🗄️ database 🗄️ network-wired 🌐
done ✅ check ✅ circle-check ✅ close ❌ email ✉️ letter ✉️ envelope ✉️ eye 👁️ feedback 💬 comments 💬 comment 💬 flame 🔥 fire 🔥 graph 📈 chart-line 📈 chart-pie 📊 chart-bar 📊 hashtag #️⃣ icecream 🍦 image 🖼️ info ℹ️ circle-info ℹ️ leaf 🍃 lightbulb 💡 lightning ⚡ bolt ⚡
math 🧮 calculator 🧮 notepad 📝 padlock 🔒 pencil ✏️ pen ✏️ plane ✈️ promote 📣 bullhorn 📣 bell 🔔 question ❓ circle-question ❓ ramen 🍜 mug-hot ☕ coffee ☕ utensils 🍽️ shapes 🔷 smiley 🙂 sport ⚽ futbol ⚽ target 🎯 bullseye 🎯 team 👥 users 👥 user 👤 people-group 👥
thumbsup 👍 thumbs-up 👍 tools 🛠️ screwdriver-wrench 🛠️ wrench 🔧 hammer 🔨 gear ⚙️ gears ⚙️ settings ⚙️ truck 🚚 vehicle 🚗 car 🚗 bus 🚌 train 🚆 ship 🚢 bicycle 🚲 warning ⚠️ triangle-exclamation ⚠️ coins 💰 dollar-sign 💲 money-bill 💵 credit-card 💳 piggy-bank 🐷 receipt 🧾 cart-shopping 🛒 store 🏪
phone 📞 phone-volume 📞 mobile 📱 headset 🎧 headphones 🎧 microphone 🎤 music 🎵 video 🎬 film 🎬 camera 📷 tv 📺 industry 🏭 building 🏢 house 🏠 home 🏠 hospital 🏥 school 🏫 landmark 🏛️ warehouse 🏬 kit-medical 🩹 prescription 💊 pills 💊 stethoscope 🩺 heart-pulse ❤️ heart ❤️ syringe 💉
map 🗺️ location-dot 📍 compass 🧭 mountain ⛰️ tree 🌳 sun ☀️ moon 🌙 snowflake ❄️ umbrella ☂️ seedling 🌱 newspaper 📰 folder 📁 folder-open 📂 file 📄 clipboard 📋 bookmark 🔖 tag 🏷️ paperclip 📎 calendar 📅 clock 🕒 hourglass ⏳ key 🔑 shield 🛡️ shield-halved 🛡️ lock 🔒 unlock 🔓 link 🔗
puzzle-piece 🧩 rocket 🚀 robot 🤖 bug 🐛 gamepad 🎮 palette 🎨 paintbrush 🖌️ star ⭐ trophy 🏆 medal 🏅 award 🏅 crown 👑 gem 💎 gift 🎁 flag 🚩 fingerprint 🫆 brain 🧠 handshake 🤝 scale-balanced ⚖️ gavel 🔨 briefcase 💼 suitcase 🧳 box 📦 boxes-stacked 📦 recycle ♻️ trash 🗑️ magnifying-glass 🔍 print 🖨️`;

/** Gives the emoji that is closest to one of Outline's drawings. */
export function iconReader(emoji: EmojiReader): EmojiReader {
  const parts = DRAWINGS.split(/\s+/);
  const known = new Map(Array.from({ length: parts.length / 2 }, (_, at) => [parts[at * 2].toLowerCase(), parts[at * 2 + 1]]));
  return (name) => known.get(name.toLowerCase()) ?? emoji(name.replace(/([a-z])([A-Z])/g, '$1 $2'));
}

export type EmojiReader = (name: string) => string | undefined;

/** Gives the emoji for a short name. The names come with the editor. */
export async function emojiReader(): Promise<EmojiReader> {
  const known = new Map<string, string>();
  for (const { label, emoji } of (await loadFrimousseData('en')).emojis) {
    known.set(plain(label), emoji);
    // "Thinking face" is often called just "thinking".
    if (/ face$/i.test(label) && !known.has(plain(label.slice(0, -5)))) known.set(plain(label.slice(0, -5)), emoji);
  }
  const short = SHORT.split(/\s+/);
  for (let at = 0; at < short.length; at += 2) known.set(short[at], short[at + 1]);
  return (name) => {
    const flag = /^flag-([a-z])([a-z])$/.exec(name);
    if (flag) return String.fromCodePoint(...flag.slice(1).map((letter) => 0x1f1e6 + letter.charCodeAt(0) - 97));
    return known.get(name.toLowerCase()) ?? known.get(plain(name)) ?? known.get(`${plain(name)} face`);
  };
}
