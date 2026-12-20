const { getDefaultConfig } = require("expo/metro-config");
const createFleetMetroConfig = require("@zolexora/fleet-mobile/metro");

module.exports = createFleetMetroConfig(__dirname, getDefaultConfig);
