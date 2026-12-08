# Next Train

You are about to leave and want to know whether to run. Next Train shows what is leaving from the stations around you in one list: the line in its own colour, where it is going and the minutes left. White minutes are live, grey ones come from the timetable, and a train that leaves drives off the screen in its line's colour.

Pick your place on the map in the settings and choose what you ride: underground, suburban trains, rail, trams, buses or ferries. The list covers the next hour and is long enough for every line to show both directions. Turn the wheel to go down it; Start brings you back to the top. The back screen shows six rows at a time, with the station each one leaves from.

It works wherever the open planner [Transitous](https://transitous.org) has data, which is most of Europe and North America and a good part of the rest of the world. In Munich, London, Vienna, Stockholm, Boston, Hong Kong, Toronto, New York, the Netherlands and Rennes, the bar asks a local source for live times: the city's own service, or in New York and the Netherlands an open service built on official data. If it does not answer, Transitous takes over.

![Next Train on the BUSY Bar](screenshots/front-london@8x.png)

## Settings

- **Where you are**: a place on the map. Auto-detect uses the rough area of your internet connection (ip-api.com).
- **Search radius, m**: 200 to 10000, 1000 by default.
- **Underground, Suburban, Rail, Tram, Bus, Ferry**: what to show. Underground is on by default.

## Data

[Transitous](https://transitous.org), the open worldwide planner, finds the stations and has times for most of Europe and North America. Where a city has a live-times source of its own that knows more, the bar asks it for live times: Munich (MVG), London (TfL), Vienna (Wiener Linien), Stockholm (SL), Boston (MBTA), Hong Kong (MTR, through DATA.GOV.HK), Toronto (TTC), New York (the open-source service wheresthefuckingtrain.com, which turns the MTA's live feed into small JSON), the Netherlands (OVapi, an open service built on the official feed) and Rennes (STAR). If it does not answer, Transitous takes over.

Badges with no color from the source: trams red and buses orange; in Britain trams green and buses red. A black line, like the Northern line, is drawn black on white.

## Data and privacy

To find the stations near you, the bar sends Transitous the area around the place you picked. For live times, it sends the station codes to the services listed above. If the place is left on Auto-detect, the app looks up the rough area of the bar's internet connection at ip-api.com. No account or key is needed, and the app sends nothing else.

Powered by TfL Open Data. Not affiliated with or endorsed by any of the operators or services above.

## License

MIT
