#!/bin/bash
# SWEEP lane: every level of levels.txt (MP2_Data.ras entry levels.txt, 29 sections) through tools/sweep2.sh one at a time.
# Usage: tools/sweep2_all.sh [secs=50] [levels...]
cd "$(dirname "$0")/.."
secs=${1:-50}; shift || true
L=${*:-"03_First_Hospital 04_Warehouse 05_First_Vodka 06_First_Dream 07_Maxs_Apartment 07_Maxs_Apartment_B 08_First_Address_Unknown 09_Upper_East_Side 10_Police_Station 11_Second_Address_Unknown 12_Condemned_Building 12_Condemned_Building_B 13_Construction_Site 13_Construction_Site_B 13_Construction_Site_C 14_Second_Dream 15_Second_Hospital 16_Second_Vodka 17_Crackhouse 18_Gognittis_Lot 19_Third_Address_Unknown 20_Third_Dream 21_The_Manor 21_The_Manor_B 01_Survival 02_Survival 03_Survival 04_Survival 05_Survival"}
for lv in $L; do tools/sweep2.sh "$lv" "$secs" 16; done
