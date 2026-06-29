require('dotenv').config();
const Discord = require('discord.js');
const { initializeApp, cert } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');

// Load service account (works locally AND on Railway)
let serviceAccount;
try {
  if (process.env.FIREBASE_KEY) {
    // Railway: Reads from Environment Variable (base64 encoded)
    serviceAccount = JSON.parse(Buffer.from(process.env.FIREBASE_KEY, 'base64').toString('utf8'));
  } else {
    // Local testing: Reads from file
    serviceAccount = require('./serviceAccountKey.json');
  }
  console.log('✅ Loaded service account key');
} catch (error) {
  console.error('❌ Could not load Firebase credentials');
  process.exit(1);
}

// Initialize Firebase
try {
  initializeApp({
    credential: cert(serviceAccount)
  });
  console.log('✅ Firebase initialized');
} catch (error) {
  console.error('❌ Firebase init error:', error.message);
  process.exit(1);
}

const db = getFirestore();

// Initialize Discord
const client = new Discord.Client({
  intents: [
    Discord.GatewayIntentBits.Guilds,
    Discord.GatewayIntentBits.GuildMessages,
    Discord.GatewayIntentBits.MessageContent
  ]
});

const PREFIX = process.env.PREFIX || ',';
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').map(id => id.trim()).filter(id => id);

// Badge definitions
const BADGES = {
  verified: { name: 'Verified', icon: '✅', color: '#7dd3fc' },
  developer: { name: 'Developer', icon: '💻', color: '#00ff88' },
  og: { name: 'OG', icon: '⭐', color: '#ffaa00' },
  staff: { name: 'Staff', icon: '🛡️', color: '#7dd3fc' },
  donator: { name: 'Donator', icon: '❤️', color: '#ff69b4' },
  premium: { name: 'Premium', icon: '👑', color: '#ffd700' },
  bug_hunter: { name: 'Bug Hunter', icon: '🐛', color: '#ff8c00' },
  early_supporter: { name: 'Early Supporter', icon: '🚀', color: '#a78bfa' }
};

function isAdmin(userId) {
  return ADMIN_IDS.includes(userId);
}

function formatDate(timestamp) {
  if (!timestamp) return 'Unknown';
  const date = timestamp.toDate ? timestamp.toDate() : new Date(timestamp);
  return date.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function getBadgesString(badges, customBadges = []) {
  if (!badges || badges.length === 0) return 'None';
  
  let badgeList = [];
  
  badges.forEach(badge => {
    if (BADGES[badge]) {
      badgeList.push(`${BADGES[badge].icon} ${BADGES[badge].name}`);
    }
  });
  
  if (customBadges && customBadges.length > 0) {
    customBadges.forEach(cb => {
      if (badges.includes(cb.id)) {
        badgeList.push(`🏷️ ${cb.label || cb.l || 'Custom'}`);
      }
    });
  }
  
  return badgeList.length > 0 ? badgeList.join('\n') : 'None';
}

async function lookupUser(query) {
  let userDoc = null;
  
  if (query.startsWith('<@') && query.endsWith('>')) {
    const discordId = query.slice(2, -1).replace('!', '');
    userDoc = await db.collection('users').where('discordId', '==', discordId).limit(1).get();
  } else if (query.startsWith('#')) {
    userDoc = await db.collection('users').where('uid', '==', query).limit(1).get();
  } else if (/^\d{17,19}$/.test(query)) {
    userDoc = await db.collection('users').where('discordId', '==', query).limit(1).get();
  } else {
    userDoc = await db.collection('users').where('username', '==', query.toLowerCase()).limit(1).get();
  }
  
  if (!userDoc || userDoc.empty) return null;
  
  const data = userDoc.docs[0].data();
  data._docId = userDoc.docs[0].id;
  return data;
}

function createLookupEmbed(userData) {
  const embed = new Discord.EmbedBuilder()
    .setColor(userData.accentColor || '#7dd3fc')
    .setTitle(`${userData.displayName || userData.username}'s Profile`)
    .setURL(`https://seashell.lol/${userData.username}`)
    .setThumbnail(userData.avatar || 'https://cdn.discordapp.com/embed/avatars/0.png')
    .addFields(
      { name: 'Display Name', value: userData.displayName || userData.username, inline: true },
      { name: 'Username', value: `@${userData.username}`, inline: true },
      { name: 'UID', value: userData.uid || 'Unknown', inline: true },
      { name: 'Document ID', value: userData._docId || 'Unknown', inline: true },
      { name: 'Join Date', value: formatDate(userData.createdAt), inline: true },
      { name: 'Views', value: (userData.views || 0).toLocaleString(), inline: true }
    );
  
  const badgesStr = getBadgesString(userData.badges, userData.customBadges);
  embed.addFields({ name: 'Badges', value: badgesStr, inline: false });
  
  if (userData.bio) {
    embed.setDescription(userData.bio.substring(0, 200) + (userData.bio.length > 200 ? '...' : ''));
  }
  
  embed.setFooter({ 
    text: `Role: ${userData.role || 'user'} | seashell.lol`,
    iconURL: 'https://cdn.discordapp.com/attachments/1520286517874921603/1520952429699666153/content.png?ex=6a4310d5&is=6a41bf55&hm=2bd8dacc4c56874c397a9aca939cc9281fdd3815db8d6ae34248846902a79545&'
  });
  
  if (userData.banned) {
    embed.setColor('#ff0000');
    embed.addFields({ name: '⚠️ Status', value: `Banned: ${userData.banReason || 'No reason specified'}`, inline: false });
  }
  
  return embed;
}

// Command handler
client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  if (!message.content.startsWith(PREFIX)) return;
  
  const args = message.content.slice(PREFIX.length).trim().split(/ +/);
  const command = args.shift().toLowerCase();
  
  if (command === 'lookup') {
    if (!args[0]) {
      return message.reply(`Please provide a username, UID, or Discord user to lookup.\nUsage: \`${PREFIX}lookup <username/uid/@user>\``);
    }
    
    try {
      const userData = await lookupUser(args[0]);
      
      if (!userData) {
        return message.reply(`No user found with "${args[0]}".`);
      }
      
      const embed = createLookupEmbed(userData);
      message.reply({ embeds: [embed] });
    } catch (error) {
      console.error('Lookup error:', error);
      message.reply('An error occurred while looking up the user.');
    }
  }
  
  else if (command === 'help') {
    const helpEmbed = new Discord.EmbedBuilder()
      .setColor('#7dd3fc')
      .setTitle('Seashell.lol Bot Commands')
      .setDescription('Commands for interacting with Seashell.lol profiles')
      .addFields(
        { name: `${PREFIX}lookup <user>`, value: 'Look up a Seashell.lol user', inline: false },
        { name: `${PREFIX}help`, value: 'Show this help message', inline: false }
      )
      .setFooter({ text: 'seashell.lol' });
    
    message.reply({ embeds: [helpEmbed] });
  }
  
  else if (command === 'admin' && isAdmin(message.author.id)) {
    if (!args[0]) {
      return message.reply('Admin commands: `ban`, `unban`, `addbadge`, `removebadge`, `setrole`');
    }
    
    const adminCommand = args.shift().toLowerCase();
    
    if (adminCommand === 'ban') {
      if (!args[0]) return message.reply('Usage: `,admin ban <username> [reason]`');
      const username = args[0].toLowerCase();
      const reason = args.slice(1).join(' ') || 'No reason specified';
      
      try {
        const userDoc = await db.collection('users').where('username', '==', username).limit(1).get();
        if (userDoc.empty) return message.reply(`User "${username}" not found.`);
        
        await userDoc.docs[0].ref.update({ banned: true, banReason: reason });
        message.reply(`✅ Banned **${username}**. Reason: ${reason}`);
      } catch (error) {
        console.error('Ban error:', error);
        message.reply('An error occurred.');
      }
    }
    
    else if (adminCommand === 'unban') {
      if (!args[0]) return message.reply('Usage: `,admin unban <username>`');
      const username = args[0].toLowerCase();
      
      try {
        const userDoc = await db.collection('users').where('username', '==', username).limit(1).get();
        if (userDoc.empty) return message.reply(`User "${username}" not found.`);
        
        await userDoc.docs[0].ref.update({ banned: false, banReason: '' });
        message.reply(`✅ Unbanned **${username}**.`);
      } catch (error) {
        console.error('Unban error:', error);
        message.reply('An error occurred.');
      }
    }
    
    else if (adminCommand === 'addbadge') {
      if (args.length < 2) return message.reply('Usage: `,admin addbadge <username> <badge>`');
      const username = args[0].toLowerCase();
      const badge = args[1].toLowerCase();
      
      if (!BADGES[badge]) {
        return message.reply(`Invalid badge. Available: ${Object.keys(BADGES).join(', ')}`);
      }
      
      try {
        const userDoc = await db.collection('users').where('username', '==', username).limit(1).get();
        if (userDoc.empty) return message.reply(`User "${username}" not found.`);
        
        const userData = userDoc.docs[0].data();
        const currentBadges = userData.badges || [];
        
        if (currentBadges.includes(badge)) {
          return message.reply(`User already has that badge.`);
        }
        
        currentBadges.push(badge);
        await userDoc.docs[0].ref.update({ badges: currentBadges });
        message.reply(`✅ Added **${BADGES[badge].name}** badge to **${username}**.`);
      } catch (error) {
        console.error('Add badge error:', error);
        message.reply('An error occurred.');
      }
    }
    
    else if (adminCommand === 'removebadge') {
      if (args.length < 2) return message.reply('Usage: `,admin removebadge <username> <badge>`');
      const username = args[0].toLowerCase();
      const badge = args[1].toLowerCase();
      
      try {
        const userDoc = await db.collection('users').where('username', '==', username).limit(1).get();
        if (userDoc.empty) return message.reply(`User "${username}" not found.`);
        
        const userData = userDoc.docs[0].data();
        const currentBadges = userData.badges || [];
        
        if (!currentBadges.includes(badge)) {
          return message.reply(`User doesn't have that badge.`);
        }
        
        await userDoc.docs[0].ref.update({ 
          badges: currentBadges.filter(b => b !== badge) 
        });
        message.reply(`✅ Removed **${badge}** badge from **${username}**.`);
      } catch (error) {
        console.error('Remove badge error:', error);
        message.reply('An error occurred.');
      }
    }
    
    else if (adminCommand === 'setrole') {
      if (args.length < 2) return message.reply('Usage: `,admin setrole <username> <role>`');
      const username = args[0].toLowerCase();
      const role = args[1].toLowerCase();
      
      const validRoles = ['user', 'moderator', 'admin'];
      if (!validRoles.includes(role)) {
        return message.reply(`Invalid role. Available: ${validRoles.join(', ')}`);
      }
      
      try {
        const userDoc = await db.collection('users').where('username', '==', username).limit(1).get();
        if (userDoc.empty) return message.reply(`User "${username}" not found.`);
        
        await userDoc.docs[0].ref.update({ role: role });
        message.reply(`✅ Set **${username}**'s role to **${role}**.`);
      } catch (error) {
        console.error('Set role error:', error);
        message.reply('An error occurred.');
      }
    }
  }
});

client.once('ready', () => {
  console.log(`✅ ${client.user.tag} is online!`);
  console.log(`Prefix: ${PREFIX}`);
  console.log(`Admin IDs: ${ADMIN_IDS.length > 0 ? ADMIN_IDS.join(', ') : 'None set'}`);
  client.user.setActivity('seashell.lol', { type: Discord.ActivityType.Watching });
});

client.login(process.env.DISCORD_TOKEN).catch(err => {
  console.error('❌ Login failed:', err.message);
});
