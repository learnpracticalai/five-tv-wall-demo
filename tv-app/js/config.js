/* Build-time defaults of the Wall TV app. The address can be changed on the
   TV (Enter on the waiting screen); that override is kept in the TV's
   localStorage and wins over this file. In a PC browser (the local
   simulation) the page is served by the controller itself, so an empty
   CONTROLLER_URL means "same origin". */
window.WALL_TV = {
  // the controller on the LAN (example address)
  CONTROLLER_URL: "http://192.168.50.10:8080",
  // how often the app probes api/health while it waits for the controller
  RETRY_MS: 5000,
};
